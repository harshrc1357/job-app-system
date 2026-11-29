"""
LLM Decision Layer — routes form field questions through DeepSeek V4 Flash.

Routing logic:
  Structured fields (name, email, dropdowns) → fast low-reasoning call
  Open-ended questions → low-reasoning call, grounded in the tailored .tex resume
  Salary questions → filled only when the JD itself states a salary; otherwise skipped

All autofill calls run with reasoning_effort="low" — high reasoning burned
10-25s per question on invisible thinking tokens, which is what made the
extension feel frozen.
"""
from __future__ import annotations

import logging
import re

from models import FormField, FormFieldType, LLMAnswer
from services.openrouter import chat_completion

logger = logging.getLogger(__name__)

# Keywords that indicate a simple, structured field (→ non-thinking mode)
_SIMPLE_LABEL_KEYWORDS = {
    "first name", "last name", "full name", "email", "phone",
    "mobile", "city", "state", "zip", "postal", "address",
    "linkedin", "github", "website", "portfolio", "salary",
    "start date", "earliest start", "how did you hear", "referral",
    "gender", "race", "ethnicity", "veteran", "disability",
    "age", "date of birth", "country", "nationality",
}




def is_file_upload_field(field: FormField) -> tuple[bool, str]:
    """
    Returns (True, upload_type) if the field is a resume/cover-letter upload.
    upload_type is one of: 'resume', 'cover_letter', 'other'
    """
    if field.field_type != FormFieldType.FILE:
        return False, ""
    label = (field.label + " " + field.surrounding_context).lower()
    if any(k in label for k in ["resume", "cv", "curriculum"]):
        return True, "resume"
    if any(k in label for k in ["cover letter", "cover_letter", "coverletter"]):
        return True, "cover_letter"
    return True, "other"


class LLMDecisionLayer:
    """
    Generates answers for form fields using DeepSeek V4 Flash.
    Caller must call set_context() before any generate_answer() calls.
    """

    def __init__(self, model: str = "deepseek/deepseek-v4-flash"):
        self.model = model
        self._resume_tex: str = ""
        self._jd_text: str = ""

    def set_context(self, resume_tex: str, jd_text: str):
        """Set the tailored .tex resume and job description as LLM context."""
        self._resume_tex = resume_tex
        self._jd_text = jd_text[:4000]  # Cap JD at 4000 chars

    async def generate_answer(self, field: FormField) -> LLMAnswer:
        """
        Generate an answer for a form field.
        Routes to structured, salary, or open-ended mode.
        """
        label_lower = field.label.lower()
        if "salary" in label_lower or "compensation" in label_lower or "pay" in label_lower or "expectation" in label_lower:
            return await self._salary_answer(field)

        if self._is_structured(field):
            return await self._structured_answer(field)
        return await self._open_ended_answer(field)

    # ─── Routing ─────────────────────────────────────────────────────────────

    def _is_structured(self, field: FormField) -> bool:
        """True for simple factual fields that don't need creative writing."""
        if field.field_type in (
            FormFieldType.SELECT,
            FormFieldType.RADIO,
            FormFieldType.CHECKBOX,
            FormFieldType.DATE,
            FormFieldType.NUMBER,
        ):
            return True
        label_lower = field.label.lower()
        return any(kw in label_lower for kw in _SIMPLE_LABEL_KEYWORDS)

    # ─── Structured Answer (non-thinking, fast) ───────────────────────────────

    async def _structured_answer(self, field: FormField) -> LLMAnswer:
        options_hint = ""
        if field.options:
            opts = ", ".join(o.get("text", o.get("value", "")) for o in field.options)
            options_hint = f"Available options: {opts}"

        system_prompt = (
            "You are filling a job application form. "
            "Answer the question precisely with ONLY the answer value — no explanation.\n\n"
            f"Candidate's tailored resume (for context):\n{self._resume_tex[:3000]}\n\n"
            "MAPPING RULE: If the exact candidate value (e.g. 'Texas', 'Data Science', 'F-1 OPT') is not present in the available options, "
            "you MUST intelligently map it to the closest semantic equivalent (e.g. 'TX', 'Computer Science', 'F1', 'OPT')."
        )
        user_msg = (
            f"Field label: {field.label}\n"
            f"Field type: {field.field_type}\n"
            f"{options_hint}\n"
            "Respond with ONLY the answer text. "
            "For dropdowns, respond with the exact text of the correct option. "
            "For checkboxes, respond with 'true' or 'false'. "
            "If you genuinely don't know, respond with exactly: UNKNOWN"
        )

        try:
            raw = await chat_completion(
                model=self.model,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_msg},
                ],
                max_tokens=300,
                reasoning_effort="low",
            )
            answer = raw.strip().strip('"').strip("'")
            unknown = answer.upper() == "UNKNOWN" or not answer
            return LLMAnswer(
                answer=answer,
                confidence=0.1 if unknown else 0.85,
                mode="non-thinking",
                needs_human=unknown,
            )
        except Exception as exc:
            logger.warning("LLM structured answer error: %s", exc)
            return LLMAnswer(answer="", confidence=0.0, mode="non-thinking", needs_human=True)

    # ─── Salary Answer (JD-stated salary only — otherwise skip) ──────────────

    async def _salary_answer(self, field: FormField) -> LLMAnswer:
        """
        Fill a salary field ONLY when the job description itself states a
        salary. One LLM call: extract the JD salary, apply the heuristic,
        and (for dropdowns) map to the matching option. If the JD doesn't
        mention salary, skip the field (needs_human) so the extension leaves
        it empty and moves on — no web-search guessing.
        """
        if not self._jd_text.strip():
            return LLMAnswer(answer="", confidence=0.0, mode="non-thinking", needs_human=True)

        if field.options:
            opts = ", ".join(o.get("text", o.get("value", "")) for o in field.options)
            output_hint = (
                f"The form field is a dropdown with these options: {opts}\n"
                "Map the final salary to the EXACT text of the matching option and return ONLY that option text."
            )
        else:
            output_hint = "Return ONLY the final number as a pure integer, no commas or $."

        system_prompt = (
            "You are filling a salary expectation field on a job application.\n"
            "Step 1: Find the base salary or salary range stated in the job description below. "
            "If the job description does NOT state any salary, respond with exactly: UNKNOWN\n"
            "Step 2: If a salary range was found, compute the final number:\n"
            "- If the upper limit is <= 100000: upper limit minus 5000.\n"
            "- If the upper limit is > 100000 and <= 150000: the upper limit exactly.\n"
            "- If the upper limit is > 150000: the midpoint of the range.\n"
            f"{output_hint}\n\n"
            f"=== JOB DESCRIPTION ===\n{self._jd_text[:4000]}"
        )
        try:
            raw = await chat_completion(
                model=self.model,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": f"Field label: {field.label}"},
                ],
                max_tokens=30,
                reasoning_effort="low",
            )
            answer = raw.strip()
            if not answer or "UNKNOWN" in answer.upper():
                logger.info("Salary not stated in JD — skipping field %r", field.label)
                return LLMAnswer(answer="", confidence=0.0, mode="non-thinking", needs_human=True)
            return LLMAnswer(answer=answer, confidence=0.9, mode="non-thinking", needs_human=False)
        except Exception as exc:
            logger.warning("LLM salary answer error: %s", exc)
            return LLMAnswer(answer="", confidence=0.0, mode="non-thinking", needs_human=True)

    # ─── Open-Ended Answer (resume-grounded) ─────────────────────────────────

    async def _open_ended_answer(self, field: FormField) -> LLMAnswer:
        system_prompt = (
            "You are answering an open-ended question on a job application. "
            "Your answer MUST be grounded in the candidate's tailored resume — specific, "
            "authentic, and aligned with their real experience. Never invent metrics or tools.\n\n"
            f"=== TAILORED RESUME (.tex) ===\n{self._resume_tex}\n\n"
            f"=== JOB DESCRIPTION ===\n{self._jd_text}\n\n"
            "FIRST, decide whether this question is answerable from the resume and job description:\n"
            "- ALWAYS ANSWER questions about the candidate's experience, skills, projects, "
            "motivation, or fit — e.g. 'Why do you want to work here?', 'Describe your experience "
            "with X', 'What makes you a good fit?'. These are answerable from the resume + JD by "
            "definition. Never respond NEEDS_HUMAN to these.\n"
            "- SKIP (respond with exactly NEEDS_HUMAN and nothing else) ONLY questions that require "
            "personal facts not present in the resume or job description — e.g. references and their "
            "contact details, government/tax IDs, current or past salary, notice period, "
            "'how did you hear about us', names of people at the company, security clearance details, "
            "or anything about the candidate's private life.\n\n"
            "Rules when answering:\n"
            "- LENGTH CONSTRAINT: Your answer MUST be strictly between 80 and 150 words.\n"
            "- FORMATTING CONSTRAINT: DO NOT use any em dashes (—), en dashes (–), or hyphens (-) for punctuation breaks. Use standard commas or periods instead.\n"
            "- Be specific: cite real projects, tools, metrics from the resume\n"
            "- Sound like a confident professional, not a chatbot\n"
            "- Banned words: leverage, utilize, passionate, cutting-edge, synergy, thrilled"
        )
        user_msg = (
            f"Question: {field.label}\n"
            f"Surrounding page context: {field.surrounding_context[:400]}"
        )

        try:
            raw = await chat_completion(
                model=self.model,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_msg},
                ],
                max_tokens=400,
                reasoning_effort="low",
            )
            answer = raw.strip()
            needs_human = answer.startswith("NEEDS_HUMAN")
            if needs_human:
                answer = answer.replace("NEEDS_HUMAN", "", 1).strip()
            confidence = 0.3 if needs_human else 0.78
            return LLMAnswer(
                answer=answer,
                confidence=confidence,
                mode="thinking",
                needs_human=needs_human,
            )
        except Exception as exc:
            logger.warning("LLM open-ended answer error: %s", exc)
            return LLMAnswer(answer="", confidence=0.0, mode="thinking", needs_human=True)

    # ─── Validation Helpers ───────────────────────────────────────────────────

    def validate_against_skills(self, answer: str, skills_content: str) -> bool:
        """
        Light-touch check: ensure the LLM answer doesn't mention a skill that
        isn't in the candidate's tech_skills.md. Returns True if answer seems clean.
        """
        # Extract tech terms from answer (rough heuristic — capitalised words, known patterns)
        tech_pattern = re.compile(r'\b[A-Z][a-zA-Z]{2,}\b')
        mentioned = tech_pattern.findall(answer)
        skills_lower = skills_content.lower()
        suspect = [t for t in mentioned if t.lower() not in skills_lower and len(t) > 3]
        if suspect:
            logger.debug("LLM answer mentions possibly unverified terms: %s", suspect)
        return True  # Log only — don't block; human review via HITL if needed
