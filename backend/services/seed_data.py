"""
Pre-seeded Q&A pairs covering common application fields.
Personal identity fields are generated at import time from the candidate's
profile (services.profile_store.default_profile), which reads real data from
backend/data/profile_seed.local.json if present, else the placeholder
backend/data/profile_seed.example.json — see that file for the data shape.
Work-auth entries are seeded for reference but the agent ALWAYS triggers HITL
for any work-auth field regardless of RAG score (safety rule).
"""
from __future__ import annotations

from models import ProfileData
from services.profile_store import default_profile


def _yes_no(value: bool) -> str:
    return "Yes" if value else "No"


def _personal_seed_entries(profile: ProfileData) -> list[tuple[str, str, str]]:
    identity = profile.identity
    links = profile.links
    work_auth = profile.work_authorization

    entries: list[tuple[str, str, str]] = [
        # Personal
        ("What is your first name?", identity.first_name, "personal"),
        ("What is your last name?", identity.last_name, "personal"),
        ("What is your full name?", identity.full_name, "personal"),
        ("Full name", identity.full_name, "personal"),
        ("What is your email address?", identity.email, "personal"),
        ("Email", identity.email, "personal"),
        ("What is your phone number?", identity.phone, "personal"),
        ("Phone number", identity.phone, "personal"),
        ("Where are you located?", f"{identity.city}, {identity.state}", "personal"),
        ("City", identity.city, "personal"),
        ("State", identity.state, "personal"),
        ("LinkedIn URL", links.linkedin, "personal"),
        ("LinkedIn profile", links.linkedin, "personal"),
        ("GitHub URL", links.github, "personal"),
        ("Personal website or portfolio", links.portfolio, "personal"),

        # Work Authorization — seeded for reference; agent ALWAYS routes these to HITL
        ("Are you legally authorized to work in the United States?",
         _yes_no(work_auth.authorized_us), "work_auth"),
        ("Are you authorized to work in the US?",
         _yes_no(work_auth.authorized_us), "work_auth"),
        ("Do you now or will you in the future require sponsorship for employment visa status?",
         work_auth.sponsorship_detail or _yes_no(work_auth.requires_sponsorship), "work_auth"),
        ("Will you require sponsorship?",
         work_auth.sponsorship_detail or _yes_no(work_auth.requires_sponsorship), "work_auth"),
        ("What is your current visa status?", work_auth.visa_status, "work_auth"),
        ("Are you a US citizen or permanent resident?",
         _yes_no(work_auth.us_citizen_or_pr), "work_auth"),

        # Logistics
        ("What are your salary expectations?", profile.salary_expectation, "personal"),
        ("Desired salary", profile.salary_expectation, "personal"),
        ("When can you start?", profile.notice_period, "personal"),
        ("Earliest start date", profile.notice_period, "personal"),
        ("Are you willing to relocate?",
         "Yes, open to relocation within the US" if profile.willing_to_relocate else "No",
         "personal"),
        ("Are you open to remote work?",
         "Yes, open to remote, hybrid, or on-site" if profile.open_to_remote else "No",
         "personal"),

        # Common application questions sourced from the profile
        ("How did you hear about this position?", profile.how_heard, "personal"),
        ("How did you find out about this job?", profile.how_heard, "personal"),
        ("Gender", profile.eeo.gender, "personal"),
        ("Race / Ethnicity", profile.eeo.race_ethnicity, "personal"),
        ("Are you a veteran?", profile.eeo.veteran_status, "personal"),
        ("Do you have any disabilities?", profile.eeo.disability_status, "personal"),
    ]

    if profile.education:
        education = profile.education[0]
        entries.extend([
            ("Highest level of education", education.degree, "personal"),
            ("Degree", education.degree, "personal"),
            ("University / School", education.school, "personal"),
            ("Major / Field of study", education.field_of_study, "personal"),
            ("Graduation year", education.end_date, "personal"),
        ])

    return entries


# Generic entries with no personal identity in them — safe to keep as static
# examples. The behavioral answers are illustrative STAR-format samples with
# employer names and exact internal metrics removed/rounded.
_STATIC_SEED_DATA: list[tuple[str, str, str]] = [
    # Behavioral — STAR format pre-seeded
    (
        "Tell me about a time you faced a difficult technical challenge",
        "At my last startup, I inherited a fragmented ML inference pipeline with significant P95 latency "
        "spikes under heavy daily prediction volume. I redesigned it with FastAPI async endpoints and Redis "
        "caching, cutting P95 latency by roughly 70%. The core tradeoff was accepting a short cache TTL to "
        "avoid overwhelming the GPU inference server at peak load.",
        "behavioral",
    ),
    (
        "Describe a time you worked with a cross-functional team",
        "At my last startup, I collaborated with product, design, and three engineering squads to ship a "
        "real-time analytics dashboard. I owned the data pipeline and API layer, ran weekly syncs to align "
        "on schema changes, and wrote shared API documentation that reduced integration questions "
        "significantly.",
        "behavioral",
    ),
    (
        "Tell me about a project you are most proud of",
        "Building my last startup's automated options analytics engine — it ingested live market data, ran "
        "Black-Scholes calculations in a vectorized NumPy pipeline, and surfaced actionable signals to "
        "hundreds of daily active users with sub-200ms end-to-end latency.",
        "behavioral",
    ),
    (
        "How do you handle disagreements with teammates?",
        "I start by trying to understand the other person's constraints and assumptions before defending my "
        "position. In a recent architecture debate about database choice, I proposed a short "
        "proof-of-concept spike with both options rather than a theoretical argument. The data from the "
        "spike resolved the disagreement quickly.",
        "behavioral",
    ),

    # Common application questions with no personal-profile equivalent
    ("Are you 18 years of age or older?", "Yes", "personal"),
    ("Do you have a valid driver's license?", "Yes", "personal"),
    ("Are you willing to undergo a background check?", "Yes", "personal"),
    ("Are you willing to take a drug test?", "Yes", "personal"),
]


SEED_DATA: list[tuple[str, str, str]] = _personal_seed_entries(default_profile()) + _STATIC_SEED_DATA
