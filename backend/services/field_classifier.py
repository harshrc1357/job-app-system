"""
Generic LLM fill-plan fallback — classifies form fields the deterministic
field_mapper couldn't resolve into one of:
  profile  -> a ProfileData path the extension should read the value from
  qa       -> route through /api/extension/answer (RAG/LLM/ask-user tiers)
  static   -> a fixed value not tied to personal data (e.g. file-upload markers)
  skip     -> leave untouched

Classifications are cached per (ats, field_signature) in SQLite so repeat
visits to the same ATS field never re-pay the LLM call.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re

import db
from models import ExtensionField, FieldPlanEntry, ProfileData
from services import field_mapper
from services.openrouter import chat_completion

logger = logging.getLogger(__name__)

# Leaf profile paths the LLM is allowed to choose from.
_ALLOWED_PROFILE_PATHS = [entry["profile_path"] for entry in field_mapper.load_aliases()]


def compute_field_signature(field: ExtensionField) -> str:
    """Stable signature for a field shape — ignores current_value/instance-specific noise."""
    normalized_label = field_mapper.normalize_label(field.label)
    key = "|".join([
        normalized_label,
        field.field_type,
        field.name.strip().lower(),
    ])
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]


def _detect_file_upload(field: ExtensionField) -> str | None:
    if field.field_type != "file":
        return None
    text = (field.label + " " + field.surrounding_context).lower()
    if any(k in text for k in ["resume", "cv", "curriculum"]):
        return "resume"
    if any(k in text for k in ["cover letter", "cover_letter", "coverletter"]):
        return "cover_letter"
    return "other"


async def classify_field(field: ExtensionField) -> FieldPlanEntry:
    """Classify a single field. Tries deterministic mapping first, then LLM."""
    upload_type = _detect_file_upload(field)
    if upload_type:
        return FieldPlanEntry(
            label=field.label,
            action="static",
            static_value=f"file_upload:{upload_type}",
            confidence=0.95,
        )

    match = field_mapper.match_field_to_profile_path(field.label, field.name, field.field_id)
    if match:
        path, score = match
        return FieldPlanEntry(
            label=field.label, action="profile", profile_path=path, confidence=score,
        )

    return await _classify_with_llm(field)


async def _classify_with_llm(field: ExtensionField) -> FieldPlanEntry:
    options_hint = ""
    if field.options:
        opts = ", ".join(o.get("text", o.get("value", "")) for o in field.options)
        options_hint = f"Options: {opts}\n"

    system_prompt = (
        "You classify a single job-application form field into exactly one action.\n"
        "Respond with ONLY compact JSON: "
        '{"action": "profile"|"qa"|"static"|"skip", "profile_path": "", "static_value": "", "question": ""}\n\n'
        "Rules:\n"
        f"- action=profile: field maps to one of these known profile paths (put the exact path in profile_path): "
        f"{', '.join(_ALLOWED_PROFILE_PATHS)}\n"
        "- action=qa: an open-ended or unusual question that needs a grounded answer lookup "
        "(put the cleaned question text in 'question')\n"
        "- action=static: a fixed non-personal value, e.g. a consent/agreement checkbox that should default to "
        "true (static_value='true') or an unrecognized file upload (static_value='file_upload:other')\n"
        "- action=skip: not a real fillable input, or genuinely cannot be determined\n"
        "Return ONLY the JSON object, no other text."
    )
    user_msg = (
        f"Label: {field.label}\n"
        f"Field name/id: {field.name}\n"
        f"Type: {field.field_type}\n"
        f"{options_hint}"
        f"Surrounding context: {field.surrounding_context[:300]}"
    )

    try:
        raw = await chat_completion(
            reasoning_effort="low",
            model="deepseek/deepseek-v4-flash",
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_msg},
            ],
            max_tokens=200,
            temperature=0.0,
        )
        match = re.search(r"\{.*\}", raw, re.DOTALL)
        parsed = json.loads(match.group(0)) if match else {}
        action = parsed.get("action", "skip")
        if action not in ("profile", "qa", "static", "skip"):
            action = "skip"
        return FieldPlanEntry(
            label=field.label,
            action=action,
            profile_path=parsed.get("profile_path", "") or "",
            static_value=parsed.get("static_value", "") or "",
            question=parsed.get("question", "") or field.label,
            confidence=0.75 if action != "skip" else 0.0,
        )
    except Exception as exc:
        logger.warning("Field classification LLM error for %r: %s", field.label, exc)
        return FieldPlanEntry(label=field.label, action="qa", question=field.label, confidence=0.3)


async def get_or_classify(ats: str, fields: list[ExtensionField]) -> list[FieldPlanEntry]:
    plan: list[FieldPlanEntry] = []
    for field in fields:
        signature = compute_field_signature(field)
        cached = await db.get_cached_field_plan(ats, signature)
        if cached:
            entry = FieldPlanEntry.model_validate_json(cached["plan"])
            entry.from_cache = True
            plan.append(entry)
            continue

        entry = await classify_field(field)
        plan.append(entry)
        await db.save_cached_field_plan(ats, signature, entry.model_dump_json())

    return plan
