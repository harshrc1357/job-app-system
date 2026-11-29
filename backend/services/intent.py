import json
from services.openrouter import chat_completion

SUPPORTED_INTENTS = [
    "tailor_all_today",
    "tailor_specific",
    "cover_letter_for",
    "email_for",
    "tailor_all_pending",
    "status_today",
    "unknown",
]

INTENT_SYSTEM_PROMPT = """You are an intent parser for a job application assistant. Given a user message and a list of today's jobs, classify the intent and extract parameters.

Supported intents:
- tailor_all_today: Tailor resumes for ALL jobs listed today
- tailor_specific: Tailor resume for a SPECIFIC company (extract company name)
- cover_letter_for: Generate cover letter for a specific company (extract company name)
- email_for: Generate HR outreach email for a specific company (extract company name)
- tailor_all_pending: Tailor all jobs that don't yet have a resume
- status_today: Report the status of today's jobs
- unknown: Cannot match any intent

Respond with ONLY valid JSON in this format:
{
  "intent": "<intent_name>",
  "company": "<company name if applicable, else null>",
  "confidence": <0.0-1.0>
}
"""


async def parse_intent(message: str, jobs: list, model: str) -> dict:
    job_list = "\n".join(
        f"- {j['company']} ({j['role']})" for j in jobs
    ) or "(no jobs today)"

    user_msg = f"""User message: "{message}"

Today's jobs:
{job_list}

Classify the intent and respond with JSON only."""

    try:
        response = await chat_completion(
            model=model,
            messages=[
                {"role": "system", "content": INTENT_SYSTEM_PROMPT},
                {"role": "user", "content": user_msg},
            ],
            max_tokens=200,
        )
        # Strip markdown fences if present
        cleaned = response.strip().strip("```json").strip("```").strip()
        return json.loads(cleaned)
    except Exception:
        return {"intent": "unknown", "company": None, "confidence": 0.0}
