"""
Pydantic models shared across the backend.
"""
from __future__ import annotations
from enum import Enum
from typing import Any
from pydantic import BaseModel


# ─── Form Field Types ────────────────────────────────────────────────────────

class FormFieldType(str, Enum):
    TEXT = "text"
    TEXTAREA = "textarea"
    SELECT = "select"
    RADIO = "radio"
    CHECKBOX = "checkbox"
    FILE = "file"
    DATE = "date"
    NUMBER = "number"
    EMAIL = "email"
    TEL = "tel"
    URL = "url"
    UNKNOWN = "unknown"


class FormField(BaseModel):
    label: str = ""
    field_type: FormFieldType = FormFieldType.TEXT
    selector: str = ""
    name: str = ""
    options: list[dict] | None = None          # For select/radio: [{value, text}]
    required: bool = False
    surrounding_context: str = ""              # Nearby page text for LLM context
    question_text: str = ""                    # Cleaned label used for RAG search
    current_value: str = ""                    # Pre-filled value if any
    is_work_auth: bool = False                 # Flagged by work-auth keyword detection
    is_file_upload: bool = False               # Resume / cover letter upload field
    file_upload_type: str = ""                 # "resume" | "cover_letter" | "other"
    placeholder: str = ""


# ─── RAG Memory ──────────────────────────────────────────────────────────────

class RAGResult(BaseModel):
    question: str
    answer: str
    score: float                               # 0.0 - 1.0 cosine similarity
    category: str = ""
    source: str = ""                           # "seed" | "hitl" | "auto"
    doc_id: str = ""                           # MongoDB _id for updates


# ─── LLM Decision ────────────────────────────────────────────────────────────

class LLMAnswer(BaseModel):
    answer: str
    confidence: float                          # 0.0 - 1.0
    mode: str = "non-thinking"                 # "thinking" | "non-thinking"
    needs_human: bool = False                  # LLM explicitly flagged NEEDS_HUMAN


# ─── Candidate Profile ────────────────────────────────────────────────────────

class Identity(BaseModel):
    first_name: str = ""
    last_name: str = ""
    full_name: str = ""
    preferred_name: str = ""
    email: str = ""
    phone: str = ""
    address_line1: str = ""
    city: str = ""
    state: str = ""
    postal_code: str = ""
    country: str = ""


class WorkHistoryEntry(BaseModel):
    company: str = ""
    title: str = ""
    location: str = ""
    start_date: str = ""
    end_date: str = ""
    is_current: bool = False
    description: str = ""


class EducationEntry(BaseModel):
    school: str = ""
    degree: str = ""
    field_of_study: str = ""
    start_date: str = ""
    end_date: str = ""
    gpa: str = ""


class WorkAuthorization(BaseModel):
    authorized_us: bool = False
    requires_sponsorship: bool = False
    visa_status: str = ""
    us_citizen_or_pr: bool = False
    sponsorship_detail: str = ""


class EEO(BaseModel):
    gender: str = ""
    race_ethnicity: str = ""
    hispanic_or_latino: bool = False
    veteran_status: str = ""
    disability_status: str = ""
    decline_to_answer: bool = False


class Links(BaseModel):
    linkedin: str = ""
    github: str = ""
    portfolio: str = ""
    other: list[str] = []


class CustomAnswer(BaseModel):
    """
    A user-taught, constant answer for a question that doesn't fit any fixed
    profile slot (the "Others" section). Matched to form fields client-side by
    comparing `label` against the field's label via the deterministic mapper —
    no semantic/RAG lookup — so a saved answer fills deterministically and for
    free on the next application.
    """
    label: str = ""       # the question / field label to match against
    answer: str = ""      # the constant value to fill


class ProfileData(BaseModel):
    identity: Identity = Identity()
    work_history: list[WorkHistoryEntry] = []
    education: list[EducationEntry] = []
    work_authorization: WorkAuthorization = WorkAuthorization()
    eeo: EEO = EEO()
    links: Links = Links()
    salary_expectation: str = ""
    notice_period: str = ""
    how_heard: str = ""
    willing_to_relocate: bool = True
    open_to_remote: bool = True
    # User-taught constant answers for questions with no fixed slot above.
    custom_answers: list[CustomAnswer] = []


# ─── Extension Fill-Plan ──────────────────────────────────────────────────────

class ExtensionField(BaseModel):
    """A field extracted by the content script, sent to the backend for classification."""
    label: str = ""
    name: str = ""
    field_id: str = ""
    field_type: str = "text"
    options: list[dict] | None = None
    surrounding_context: str = ""


class FieldPlanEntry(BaseModel):
    """Backend's classification of one extracted field."""
    label: str
    action: str                      # "profile" | "qa" | "static" | "skip"
    profile_path: str = ""           # dotted path into ProfileData, e.g. "identity.first_name"
    static_value: str = ""
    question: str = ""               # cleaned question text to route through /answer
    confidence: float = 0.0
    from_cache: bool = False


# ─── HITL WebSocket Messages ─────────────────────────────────────────────────

class HITLMessageType(str, Enum):
    # Server → Client
    STATUS = "status"
    QUESTION = "question"
    DRAFT_REVIEW = "draft_review"
    CONFIRM_SUBMIT = "confirm_submit"
    RAG_SAVE_PROMPT = "rag_save_prompt"
    OTP_NEEDED = "otp_needed"
    CAPTCHA = "captcha"
    COVER_LETTER_REQUIRED = "cover_letter_required"
    ERROR = "error"
    COMPLETE = "complete"
    FIELD_FILLED = "field_filled"             # Informational: field was auto-filled

    # Client → Server
    ANSWER = "answer"
    APPROVE_DRAFT = "approve_draft"
    CONFIRM_SUBMIT_RESPONSE = "confirm_submit_response"
    RAG_SAVE_RESPONSE = "rag_save_response"
    OTP_CODE = "otp_code"
    CAPTCHA_SOLVED = "captcha_solved"
    COVER_LETTER_READY = "cover_letter_ready"
    CANCEL = "cancel"


class HITLMessage(BaseModel):
    type: str
    id: str = ""
    # Question/draft fields
    field_label: str = ""
    field_type: str = ""
    options: list[dict] | None = None
    draft_answer: str = ""
    draft_confidence: float | None = None
    reason: str = ""
    # Status fields
    message: str = ""
    progress: float | None = None
    # CAPTCHA
    screenshot: str = ""                       # base64 encoded PNG
    # RAG save
    question: str = ""
    answer: str = ""
    # Submit confirmation
    company: str = ""
    role: str = ""
    # Field fill info
    source: str = ""                           # "rag_auto"|"rag_llm"|"llm"|"hitl"
    rag_score: float | None = None
    # Result
    result: dict[str, Any] | None = None
    timestamp: str = ""
