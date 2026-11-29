"""
Q&A routing for the extension's open-ended fields.

Every question is answered by the LLM, grounded in the tailored resume + JD
(there is no RAG lookup — the tailored resume and JD already contain
everything answerable, and the profile/custom_answers fast path in the
extension handles user-taught constants before a question ever reaches here).

  LLM answers confidently                  -> "llm_assisted"  (fill the field)
  LLM flags needs_human (personal question,
  or salary not stated in the JD)          -> "skip"          (leave empty, move on)
  no resume_tex and no jd_text at all      -> "skip"          (nothing to ground on)

Kept separate from routes/extension.py so it's unit-testable without a live
OpenRouter connection — callers inject an LLMDecisionLayer instance.
"""
from __future__ import annotations

from models import FormField, FormFieldType, LLMAnswer
from services.llm_decision import LLMDecisionLayer


def _skip() -> dict:
    return {"tier": "skip", "answer": "", "confidence": 0.0}


async def generate_grounded_answer(
    question: str,
    resume_tex: str = "",
    jd_text: str = "",
    llm: LLMDecisionLayer | None = None,
    field_type: str = "text",
    options: list[dict] | None = None,
) -> dict:
    if not (resume_tex or jd_text):
        return _skip()

    active_llm = llm or LLMDecisionLayer()
    active_llm.set_context(resume_tex, jd_text)
    try:
        resolved_type = FormFieldType(field_type)
    except ValueError:
        resolved_type = FormFieldType.TEXT
    field = FormField(
        label=question,
        field_type=resolved_type,
        question_text=question,
        options=options,
    )
    result: LLMAnswer = await active_llm.generate_answer(field)
    if result.needs_human or not result.answer:
        return _skip()
    return {
        "tier": "llm_assisted",
        "answer": result.answer,
        "confidence": result.confidence,
    }
