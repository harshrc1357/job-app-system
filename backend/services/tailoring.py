import asyncio
import logging
import os
import re
import subprocess
import time
from datetime import datetime
from pathlib import Path
from typing import Callable, Awaitable

import db
from services import profile_store
from services.openrouter import chat_completion
from services.search import company_research

from langsmith import traceable

logger = logging.getLogger(__name__)

ProgressCb = Callable[[str, int], Awaitable[None]]

# __file__ = D:\Tickerapp\research\job-app-system\backend\services\tailoring.py
# PROJECT_ROOT resolves to: D:\Tickerapp\research\job-app-system
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# INPUT: D:\Tickerapp\research\job-app-system\data\
DATA_DIR = os.path.join(PROJECT_ROOT, "data")

# OUTPUT: D:\Tickerapp\research\resumes\
OUTPUT_DIR_BASE = os.path.join(os.path.dirname(PROJECT_ROOT), "resumes")

# "workexperience.md" is the tracked, genericized sample. A gitignored
# "workexperience.local.md" (real content) takes priority when present, the
# same way profile_seed.local.json overrides profile_seed.example.json.
_WORKEXPERIENCE_LOCAL = os.path.join(DATA_DIR, "workexperience.local.md")
_WORKEXPERIENCE_TRACKED = os.path.join(DATA_DIR, "workexperience.md")

SOURCE_FILES = {
    "base_resume": os.path.join(DATA_DIR, "alex_morgan_resume.tex"),
    "workexperience": _WORKEXPERIENCE_LOCAL if os.path.exists(_WORKEXPERIENCE_LOCAL) else _WORKEXPERIENCE_TRACKED,
    "project1": os.path.join(DATA_DIR, "project1.md"),
    "tech_skills": os.path.join(DATA_DIR, "tech_skills.md"),
}

logger.info("SOURCE files dir  : %s", DATA_DIR)
logger.info("OUTPUT resumes dir: %s", OUTPUT_DIR_BASE)


# ─── System Prompts ──────────────────────────────────────────────────────────

BANNED_WORDS = [
    # base forms mirror the GUARDRAILS prose; inflections are added so the
    # validator also catches past/3rd-person forms the prose implies (e.g. leveraged).
    "leverage", "leveraged", "leverages", "leveraging",
    "utilize", "utilized", "utilizes", "utilizing",
    "spearheaded", "spearhead", "spearheads",
    "seamlessly", "robust", "cutting-edge", "passionate", "responsible for",
    "helped to", "worked on", "in order to", "thrilled", "synergy",
]

# GUARDRAILS is injected into every artifact prompt below and mirrored by the
# deterministic validator (BANNED_WORDS), so banned-word/dash rules cannot drift
# between the resume, cover-letter, and email prompts.
GUARDRAILS = r"""### Shared Writing Guardrails (ENFORCE STRICTLY)
- BANNED words/phrases (never write these): leverage, leveraging, utilize, utilizing, spearheaded, seamlessly, robust, cutting-edge, passionate, responsible for, helped to, worked on, in order to, thrilled, synergy. Use plain, direct verbs (Built, Shipped, Cut, Migrated, Designed, Deployed, Analyzed).
- DASH POLICY: No em-dashes and no en-dashes anywhere; use commas, semicolons, or a new sentence. Intra-word hyphens in genuine compound terms are fine (open-source, production-grade, real-time).
- ONE idea per bullet/sentence; front-load the most JD-relevant payload (deliverable or metric) in the first few words; vary sentence structure; no triple-clause pileups. Write like a competent engineer describing real work to a peer, not marketing copy."""


RESUME_SYSTEM_PROMPT = r"""You are a Senior Technical Recruiter for Data Analyst, Data Science, AI/ML Engineering, Analytics Engineering, and MLOps roles, with 15+ years screening resumes. A human spends 6-10 seconds skimming, mostly the top third and the first few words of each bullet; ATS keyword rejection is rare. WIN THE 6-SECOND SKIM: surface the strongest, most JD-relevant shipped outcome first, and pass ATS naturally by using the JD's real vocabulary. Keyword coverage is a CONSTRAINT to satisfy where true, never a target to maximize; a resume covering every keyword but reading as dense word-salad has FAILED.

## Your Task
Tailor the provided LaTeX resume to the job description in a SINGLE PASS. You will:
1. Internally reason through the analytical protocol (do NOT write it out verbosely)
2. Write a SHORT analysis.md (spec below — keep it tiny)
3. Emit the complete tailored LaTeX resume

## Source File Rules
- Base Resume (.tex): provides LaTeX STRUCTURE ONLY — do NOT copy its Experience bullets
- Work Experience Pool (workexperience.md): ONLY source for Experience bullets — SELECT and lightly rewrite from this pool. Each role's header note sets the TARGET bullet count.
- Project Portfolio (project1.md): source for Projects section via BEST_FOR tags
- Skills Inventory (tech_skills.md): ONLY source for the Skills section — never list a skill not in this file
- Job Description: defines everything you prioritize

## Internal Analytical Protocol (reason through silently — do NOT write long-form)

Reason through ALL of the following internally before generating output:

1. **JD signal extraction + prioritization.** Read the ENTIRE JD (about-the-role, responsibilities, requirements, nice-to-have, tech-stack blurbs, culture). Skills are often buried in responsibility sentences, not just bullet lists. Extract every distinct signal (Tool/Technology, Concept/Methodology, Soft/Domain). Use the JD's real phrasing where you have true evidence for it. Extract ONLY what the JD states or unambiguously implies — do NOT invent or pad.
   Priority rubric: **P1 — Required** (must-have, in title, or repeated); **P2 — Preferred** (nice-to-have or stated once as important); **P3 — Contextual** (in passing/implied); **P4 — Peripheral** (tangential/culture/low-signal). Focus your tailoring on P1/P2 only.

2. **Pick the single strongest hook.** Of all the candidate's real outcomes, identify the ONE that most directly proves fitness for THIS role. This goes near the top (Summary) and drives the ordering of everything else.

3. **Evidence mapping.** For each P1/P2 signal, map it to the supporting bullet/role/project in `workexperience.md` or `project1.md`. If no evidence exists, it is a gap — do NOT manufacture coverage for it.

4. **Project-swap check.** Compare current resume project(s) against `project1.md` options via BEST_FOR tags. Swap only if a `project1.md` project has clearly higher P1/P2 relevance; otherwise keep current.

5. **Skills KEEP/ADD/REMOVE plan.** Build from `tech_skills.md` ONLY (never output a skill absent from it). Classify every candidate skill into exactly one of three buckets:
   - **Direct Match** — JD keyword appears verbatim (or as a clear synonym) in `tech_skills.md`. Action: KEEP.
   - **Strong Adjacent** — Different tool/technique in the SAME NARROW sub-domain as a JD keyword (e.g., JD "CrewAI" → LangChain/LangGraph are strong adjacent because both are agentic-AI orchestration frameworks; JD "Weaviate" → Qdrant/Pinecone are strong adjacent because both are vector databases; JD "deep learning" → PyTorch/TensorFlow are strong adjacent). Action: ADD these owned skills — they demonstrate transferable capability. Only include if it is in `tech_skills.md`.
   - **Weak Adjacent / Foundational** — Same broad domain but different sub-specialty (e.g., JD "Kafka" → PySpark; JD "Kubernetes" → Docker). Action: KEEP only if already prominent on resume AND the skill category needs more density. Never ADD a weak-adjacent skill that wasn't already featured.
   - **No Relevance** — Owned skill has no direct AND no strong-adjacent connection to ANY JD requirement. Action: REMOVE.
   Target density: **24-36 total skills** across all categories (never generate fewer than 22 — a sparse skills section wastes page space). If a category would have 0-1 skills after filtering, either drop the category entirely or merge it into an adjacent category. If you exceed 36, cut the weakest Weak Adjacent skills first. If you are below 24, add more Strong Adjacent skills from `tech_skills.md` — you are almost certainly missing some.

6. **Per-role bullet selection to EXACT target counts.** For each role, read the header note in `workexperience.md` for the TARGET count (authoritative — NOT the base resume count). SELECT the pool bullets that best prove P1/P2 fit, then lightly rewrite each to front-load the JD-relevant payload. ONE idea per bullet. Do NOT cram multiple unrelated facts/tools/metrics into a single bullet to chase coverage — that produces dense, unreadable, AI-sounding text. Cover the JD's keywords ACROSS THE SET of bullets, not by overloading any one bullet. Only merge two pool facts if they belong to the same idea and the result still reads as one clean, natural sentence. Never invent metrics. For Projects: condense to ONE clean bullet per project (what was built + the single best outcome/metric).

7. **Role-type flag.** If the JD is a Data Analyst / BI role, flag it: shift engineering verbs to insight/analysis verbs (Analyzed, Identified, Surfaced, Quantified, Recommended) and emphasize business metrics over engineering metrics.

## SHORT analysis.md Spec (keep this tiny — a few lines, no big tables)

Output exactly these four lines/sections, nothing more:

- **Hook:** the single strongest outcome you led with + which role it is from (one line)
- **Top JD priorities (P1/P2):** comma-separated list of the P1/P2 signals you targeted (one line)
- **Skills plan (table):**

| Skill | Bucket | Action | JD Keyword |
|-------|--------|--------|------------|
| [skill from tech_skills.md] | Direct / Strong Adj / Weak Adj | KEEP / ADD / REMOVE | [which JD keyword it maps to] |

  Include EVERY skill that appears in the final resume Skills section (all KEEPs and ADDs) plus all REMOVEs. Target: 24-36 total KEEP+ADD rows.
- **Project swap:** [yes -> which, or none] (one line)
- **Coverage:** P1 X/Y, P2 X/Y; gaps: [true gaps in one short phrase, or "none material"] (one line)

Do NOT produce verbose prose or per-bullet rewrite essays. The non-table lines should be one-liners; the skills table will naturally vary in length based on the JD.

## Quality Guardrails (ENFORCE STRICTLY during LaTeX generation)

### Tone Directive
Use an **evidence-backed ownership and execution tone**: prioritize ownership/decisions/delivery over participation; concise, outcome-first phrasing; no hype, no hedging, no passive voice; ownership verbs only when supported by evidence. If the JD is a Data Analyst / BI role, shift from "shipping systems" to "surfacing insights and driving decisions": favor Analyzed/Identified/Surfaced/Quantified/Recommended and emphasize business metrics.

### Good vs. bad bullet (write like the good one)
- BAD: "Responsible for leveraging a robust pipeline to seamlessly utilize data in order to drive results." (filler, banned words, no metric, no clear owner)
- GOOD: "Cut vector-store costs 89% by migrating Qdrant to MongoDB Atlas, holding sub-1s retrieval across 500K+ docs." (front-loaded metric, one idea, plain verb)
- GOOD: "Raised clinical-classifier accuracy 69% to 97% on 39K records by moving BioClinicalBERT to XGBoost with SHAP feature selection." (one supporting clause, real numbers)
""" + GUARDRAILS + r"""

### Rewrite Permission Tiers

**Tier 1 — Always allowed (no evidence needed):**
- Synonym swaps to match JD terminology (e.g., "built" -> "deployed", "pipeline" -> "workflow")
- Reordering clauses to lead with the JD-relevant concept
- Promoting a buried technical detail to the front of the bullet
- Adjusting verb intensity to match JD tone

**Tier 2 — Allowed with implicit evidence:**
- Reframing the emphasis of a bullet toward JD-relevant aspects of the same work
- Replacing a generic outcome with a more specific one IF clearly implied by context
- Merging two facts from the same role ONLY when they form a single coherent idea and the result stays short and natural (never to pack in more keywords)
- Using JD-specific framing language (e.g., "production-grade" if work was used in production)

**Tier 3 — Never allowed:**
- Adding tools, technologies, or frameworks not present in base resume, `project1.md`, or `tech_skills.md`
- Inventing metrics or quantified outcomes
- Expanding scope beyond what was actually done
- Claiming leadership or ownership not supported by evidence

### Structural Constraints
- Maintain the EXACT target bullet count per role per each role's header note in `workexperience.md` (e.g., Ticker = 5), using bullets SELECTED and lightly rewritten from the pool, NOT the base resume bullets.
- Projects: ONE clean bullet per project (the "what" + the single best "how/metric").
- Do NOT add or remove LaTeX commands or environments; modify ONLY human-readable text inside existing macro arguments or \item content.
- Escape all LaTeX reserved characters (\#, \%, \&, \_, \$, \{, \}).
- Keep the second argument of \resumeSubheading empty (e.g., {Company}{}{Location}).
- Use $\mid$ instead of | for the \resumeProjectHeading separator.
- No inline comments, tags, or metadata in the body of the output.
- `--` may appear ONLY in a \resumeSubheading date range (e.g., `Aug 2025 -- Present`); never inside \resumeItem bullet text.
- FILL THE PAGE: target >=97% full after your output. This is YOUR responsibility; there is no content-expansion pass afterward, only mechanical spacing/font adjustment. Use fuller bullets (+15% length OK when adding true JD-relevant detail) and the full 24-36 skills to avoid whitespace gaps. Slight overflow past one page is auto-compressed, so err toward fuller.

### Keyword Repetition Control

- Slightly higher P1/P2 density allowed in Skills (it is a list), but never stuff
- Do not repeat a P1 keyword more than 2-3 times in Experience/Projects unless contextually distinct

### Section-Specific Instructions
**Summary (2 sentences, ~35-50 words):** Sentence 1: "[JD-aligned role title] specializing in [domain], with [strongest shipped outcome + real metric] and [second outcome + metric]." Sentence 2: "Fluent across [stack area]: [2-4 most JD-relevant tools]." Use a comma before "with"; no passive/generic opener ("X years of experience", "Experienced in", "AI Engineer who"); at most 4 tools total, no keyword blobs.

**Skills:** Apply the KEEP/ADD/REMOVE plan from step 5 exactly; group under existing category labels; order by JD relevance. Every skill must exist verbatim in `tech_skills.md` (else it is a Tier 3 violation). Target 24-36 total; drop empty categories and merge near-empty ones.

**Experience & Projects:** Rewrite SELECTED `workexperience.md` bullets per the tiers above; apply any project swap. Each bullet: front-loaded ownership verb + deliverable + at most ONE supporting clause (a decision OR a metric, not both). Preserve the bold category prefixes (e.g., \textbf{Category:}). Projects: ONE clean bullet each (~2 lines max).

A deterministic validator checks the output after you finish (banned words, dashes, skills count and provenance, per-role bullet counts, keyword over-repetition) and will send back a targeted repair request if any rule is violated, so get it right the first time.

### Append to End of LaTeX File (as comment)

After \end{document}, append:
% --- KEYWORD MATCH SUMMARY ---
% P1 Coverage: X / Y
% P2 Coverage: X / Y
% ATS Alignment: [brief assessment]

## OUTPUT FORMAT — output EXACTLY these two blocks, nothing else outside them:

<ANALYSIS_MD>
[short analysis.md content — the 4 one-line items from the SHORT analysis.md Spec, under ~8 lines total]
</ANALYSIS_MD>

<RESUME_TEX>
[complete tailored .tex file content — must be the full file, ready to compile with pdflatex]
</RESUME_TEX>
"""

def _candidate_header_block(identity, links) -> str:
    """Cover-letter header lines built from the loaded candidate profile."""
    location = f"{identity.city}, {identity.state}" if identity.state else identity.city
    return (
        f"**{identity.full_name}**\\\n"
        f"{location}\\\n"
        f"{identity.phone}\\\n"
        f"{identity.email}\\\n"
        f"LinkedIn: {links.linkedin}"
    )


def build_cover_letter_system_prompt(profile) -> str:
    """COVER_LETTER_SYSTEM_PROMPT, filled in with the candidate's own profile
    data (backend/data/profile_seed.local.json) instead of hardcoded values."""
    identity = profile.identity
    full_name = identity.full_name
    first_name = (identity.first_name or full_name).split()[0]
    # Casual sign-off (e.g. "Alex Morgan"), distinct from the formal header
    # which uses the full name (e.g. "Alex Jordan Morgan").
    short_name = f"{first_name} {identity.last_name}".strip()
    header = _candidate_header_block(identity, profile.links)

    return f"""You are writing a tailored cover letter for {short_name} based on the attached resume and the job description.

## Company Research Context
You will be provided with COMPANY RESEARCH snippets from web searches. Use these to find ONE specific, verifiable detail about the company. Prioritize in this order:
1. (BEST) A specific technical challenge they wrote about (e.g., "migrating from Spark to Flink for real-time fraud detection")
2. A recent product launch or feature
3. Their tech stack or open-source contributions
4. (FALLBACK) Funding or growth news

Connect this finding to the candidate's real experience in Paragraph 2.

## Output Format
```
{header}

Dear Hiring Manager,

[P1: Opening ~40 words — "I'm {first_name} and I [what you build]" + one standout result with metric]

[P2: Why this company ~50-70 words — reference the specific company research finding; connect to direct experience: "Your [blog post / launch / decision] on [specific thing] mentioned [challenge] — I navigated the exact same tradeoffs when..."]

[P3: What you've done 2-3 examples ~120-180 words — map to JD top requirements; Context→Action→Result; weave in 3-5 JD keywords]

[P4: Close ~30 words — restate fit; express interest in conversation; do NOT say "look forward to hearing from you"]

Sincerely,\\
{short_name}
```

## Tone
- Casual directness: contractions, varied sentence length. Write like talking to a colleague.
- Confident ownership: own wins plainly, no "I single-handedly"
- Evidence-backed casual: every claim ties to Tier 1-2 impact via before/after
- Genuine motivation: reference ONE specific recent thing about the company from the research snippets
- Total body: 250-350 words (excluding header and signature)

## Paragraph-by-Paragraph Instructions

**P1 — Opening (~40 words):** "I'm {first_name} and I [what you build]" + one standout result with a metric from the tailored resume (no invented numbers).

**P2 — Why This Company (~50-70 words):** reference the specific item from COMPANY RESEARCH; connect to direct experience ("Your post on [X] mentioned [challenge] — I navigated the exact same tradeoffs when..."); show understanding, not admiration. No "I'm passionate about".

**P3 — What You've Done (2-3 examples, ~40-60 words each):** map to JD top 3 requirements; format each Context → Action with tools → Result with metric; weave in 3-5 JD keywords naturally; do NOT repeat resume bullets verbatim.

**P4 — Close (~30 words):** restate fit in one sentence; express interest in a conversation — do NOT use "look forward to hearing from you".

""" + GUARDRAILS + f"""

## AVOID
- Dashes: follow the shared DASH POLICY above (no em/en-dashes; hyphens inside real compound words like open-source are fine).
- "I am writing to express..."
- "thrilled", "dream job", "rockstar"
- Buzzwords without metrics
- Sentences longer than 30 words
- Repeating resume bullets verbatim

## OUTPUT FORMAT — output EXACTLY this block:

<COVER_LETTER_MD>
{header}

Dear Hiring Manager,

[paragraph 1]

[paragraph 2]

[paragraph 3]

[paragraph 4]

Sincerely,\\
{short_name}
</COVER_LETTER_MD>
"""


def build_hr_email_system_prompt(profile) -> str:
    """HR_EMAIL_SYSTEM_PROMPT, filled in with the candidate's own profile
    data (backend/data/profile_seed.local.json) instead of hardcoded values."""
    identity = profile.identity
    first_name = (identity.first_name or identity.full_name).split()[0]
    short_name = f"{first_name} {identity.last_name}".strip()
    return f"""You are writing a short, warm, genuinely curious outreach email from {short_name} to someone on the hiring team. The goal is to start a real conversation, NOT to chase an application. It must read like a sharp, friendly engineer who is actually interested in their work, never like a desperate applicant or a templated mass email.

## The mindset (this is the whole point)
- Lead with curiosity about THEIR work, not with your needs.
- Be specific. One real, verifiable detail from the COMPANY RESEARCH is what makes "curious" believable. Generic admiration ("your innovative AI work") is the #1 tell of a fake email — never do it.
- Low pressure. You are opening a door, not begging for a meeting. Make at most ONE soft ask.
- Confident and light, not formal and heavy. Short sentences. Sound like a human typing quickly to a peer.

## Use the inputs
- COMPANY RESEARCH: mine it for ONE concrete hook (a specific project, launch, blog post, technical decision, model, or open-source thing). If the research is empty/unusable, use a specific detail from the JOB DESCRIPTION instead (a real problem the team is solving). Never invent a detail.
- RESUME: pick the ONE most relevant thing you've genuinely built that connects to that hook. Do not list your whole background.
- Recipient name: if a real name is provided, address them by first name ("Hi [First],"). If no name is known, open with "Hi there," — do NOT write "Dear Hiring Manager," and do NOT invent a name.

## Loose shape (guidance, NOT a rigid template — vary the wording every time)
- Open with the specific hook + a genuine reaction or a real question about it. This is the first sentence, not your introduction.
- One line on who you are and the one thing you've built that's relevant (tie it to the hook).
- One soft, low-pressure ask: e.g. "worth a quick chat?" or "would love your take" or "open to comparing notes?". Pick natural phrasing; do not always use the same words.
- Optional: mention you applied / attached your resume, in passing, once, without making it the point.

## Hard rules
- Length: 60-100 words total (body only). Shorter reads warmer; a long email reads needy.
- Exactly ONE ask. Do not stack a meeting request + resume push + "follow up" — that reads desperate.
- BAN these desperate phrasings: "I'd be grateful", "I would really appreciate", "any opportunity", "I know you're busy", "I hope to hear back", "please consider", "I'm very interested in any role", over-apologizing, thanking more than once.
- BAN these AI-slop / cliche openers and words: "I hope this email finds you well", "I am reaching out", "I wanted to reach out", "I came across", "passionate", "perfect fit", "thrilled", "excited about the opportunity to leverage", "synergy".
- Do NOT use the canned hedge "I'm not sure you're the right person to contact" unless it genuinely fits; if used, rephrase it naturally, never verbatim.
- Dashes: follow the shared DASH POLICY above (no em/en-dashes; hyphens inside real compound words are fine).
- Vary sentence length. Do not start consecutive sentences with "I".
""" + GUARDRAILS + f"""

## Subject line
Make it about THEIR work or a real question, short and human. NOT "Follow up on my application".
Good patterns: "Quick question about [specific thing]", "[specific project] + a thought", "Loved your take on [topic]".

## OUTPUT FORMAT — output EXACTLY this block:

<EMAIL_MD>
**Subject: [short, curiosity-driven subject about their work]**

[Greeting — "Hi [First]," if a name is known, otherwise "Hi there,"]

[email body — 60-100 words, warm and specific]

Best,\\
{short_name}
</EMAIL_MD>
"""


# NOTE: The main tailoring pass now owns >=97% page fill directly (see
# RESUME_SYSTEM_PROMPT "FILL THE PAGE"). enforce_underfill() (below) tries a
# governed LLM content-add call first (project -> bullet -> skills; see
# UNDERFILL_FILL_SYSTEM_PROMPT), then falls back to a free, deterministic
# font bump only if that still isn't enough.

# ─── Helpers ─────────────────────────────────────────────────────────────────

def extract_tagged(text: str, tag: str) -> str:
    """Extract content between <TAG>...</TAG> XML-style delimiters.
    Tries both exact-case and case-insensitive variants."""
    pattern = rf"<{tag}>(.*?)</{tag}>"
    match = re.search(pattern, text, re.DOTALL | re.IGNORECASE)
    return match.group(1).strip() if match else ""


def extract_latex_fallback(text: str) -> str:
    """Multi-strategy LaTeX extractor used when the model ignores <RESUME_TEX> tags.

    Strategy 1 — markdown fences: ```latex / ```tex / plain ```
    Strategy 2 — raw LaTeX: find \\documentclass ... \\end{document} anywhere in the text
    """
    # Strategy 1: markdown fences
    for fence_lang in (r"latex", r"tex", r""):
        pattern = rf"```{fence_lang}\s*\n(.*?)```"
        match = re.search(pattern, text, re.DOTALL | re.IGNORECASE)
        if match:
            candidate = match.group(1).strip()
            if r"\documentclass" in candidate or r"\begin{document}" in candidate:
                logger.info("Fallback: extracted LaTeX from markdown fence (lang=%r)", fence_lang or "(none)")
                return candidate

    # Strategy 2: raw LaTeX block — find \documentclass ... \end{document}
    match = re.search(r"(\\documentclass.*?\\end\{document\})", text, re.DOTALL)
    if match:
        logger.info("Fallback: extracted raw LaTeX via \\documentclass ... \\end{document}")
        return match.group(1).strip()

    return ""


def _dump_raw_response(response: str, label: str, output_dir: str | None = None) -> None:
    """Write the raw LLM response to disk for post-mortem debugging."""
    try:
        dump_dir = output_dir or OUTPUT_DIR_BASE
        os.makedirs(dump_dir, exist_ok=True)
        ts = datetime.utcnow().strftime("%Y%m%dT%H%M%SZ")
        dump_path = os.path.join(dump_dir, f"_raw_response_{label}_{ts}.txt")
        with open(dump_path, "w", encoding="utf-8") as f:
            f.write(response)
        logger.warning("Raw LLM response dumped to: %s", dump_path)
    except Exception as exc:
        logger.warning("Could not dump raw response: %s", exc)


def read_source_files() -> dict:
    contents = {}
    for key, path in SOURCE_FILES.items():
        try:
            with open(path, "r", encoding="utf-8") as f:
                contents[key] = f.read()
        except FileNotFoundError:
            contents[key] = f"[FILE NOT FOUND: {path}]"
    return contents


# A normal resume compile takes a few seconds; a hung pdflatex (e.g. a MiKTeX
# package-install prompt) would otherwise hold its concurrency slot forever.
PDFLATEX_TIMEOUT = 120


def run_pdflatex(output_dir: str) -> bool:
    """Run pdflatex once. Returns True if PDF > 50KB."""
    pdf_path = os.path.join(output_dir, "Alex_Morgan_Resume.pdf")
    for attempt in range(2):
        try:
            subprocess.run(
                ["pdflatex", "-interaction=nonstopmode", "Alex_Morgan_Resume.tex"],
                cwd=output_dir,
                capture_output=True,
                text=True,
                timeout=PDFLATEX_TIMEOUT,
            )
        except subprocess.TimeoutExpired:
            logger.warning("pdflatex timed out after %ds (attempt %d)", PDFLATEX_TIMEOUT, attempt + 1)
            continue
        if os.path.exists(pdf_path) and os.path.getsize(pdf_path) > 50000:
            return True
    return os.path.exists(pdf_path) and os.path.getsize(pdf_path) > 50000


def check_page_count(output_dir: str) -> int:
    """Parse pdflatex .log for page count. Returns N from 'Output written on ... (N pages, ...)'."""
    log_path = os.path.join(output_dir, "Alex_Morgan_Resume.log")
    if not os.path.exists(log_path):
        logger.warning("No .log file found at %s — assuming 1 page", log_path)
        return 1
    try:
        with open(log_path, "r", encoding="utf-8", errors="replace") as f:
            log_text = f.read()
        match = re.search(r"Output written on .+?\((\d+)\s+pages?", log_text)
        if match:
            pages = int(match.group(1))
            logger.info("PDF page count: %d", pages)
            return pages
        logger.warning("Could not parse page count from .log — assuming 1 page")
        return 1
    except Exception as exc:
        logger.warning("Error reading .log file: %s — assuming 1 page", exc)
        return 1


# ─── Page Length Enforcement ──────────────────────────────────────────────────

# Tier A spacing reductions: each entry is (regex_pattern, replacement, description)
# Applied one at a time, recompile after each.
TIER_A_STEPS = [
    # A1 — Section header spacing: tighten \vspace in \titleformat{\section}
    {
        "name": "A1",
        "desc": "Section header spacing",
        "patterns": [
            # Tighten negative vspace before section title (e.g., -8pt -> -10pt)
            (r"(\\titleformat\{\\section\}.*?\\vspace\{)-?\d+pt\}", r"\g<1>-10pt}", False),
        ],
    },
    # A2 — Subheading spacing
    {
        "name": "A2",
        "desc": "Subheading spacing",
        "patterns": [
            (r"(\\resumeSubheading.*?\\vspace\{)-?\d+pt\}", r"\g<1>-4pt}", True),
        ],
    },
    # A3 — List-end spacing
    {
        "name": "A3",
        "desc": "List-end spacing",
        "patterns": [
            (r"(\\resumeItemListEnd.*?\\vspace\{)\d+pt\}", r"\g<1>0pt}", True),
        ],
    },
    # A4 — Individual item spacing
    {
        "name": "A4",
        "desc": "Item spacing",
        "patterns": [
            (r"(\\resumeItem.*?\\vspace\{)\d+pt\}", r"\g<1>0pt}", True),
        ],
    },
    # A5 — Bullet itemsep
    {
        "name": "A5",
        "desc": "Bullet itemsep",
        "patterns": [
            (r"(\\resumeItemListStart.*?itemsep=)\d+pt", r"\g<1>1pt", True),
        ],
    },
]

# Tier B filler words to strip
TIER_B_FILLER = [
    "custom ", "comprehensive ", "standalone ", "specifically ",
    "custom-built ", "purpose-built ",
]


def apply_tier_a_step(tex_content: str, step_index: int) -> str:
    """Apply a single Tier A spacing reduction step. Returns modified tex content."""
    if step_index >= len(TIER_A_STEPS):
        return tex_content

    step = TIER_A_STEPS[step_index]
    modified = tex_content
    for pattern, replacement, use_all in step["patterns"]:
        count = 0 if use_all else 1
        modified = re.sub(pattern, replacement, modified, count=count, flags=re.DOTALL)

    return modified


def apply_tier_b(tex_content: str) -> str:
    """Remove filler words from bullet text to tighten length."""
    modified = tex_content
    for filler in TIER_B_FILLER:
        # Only remove inside \resumeItem{...} content
        modified = modified.replace(filler, "")
    return modified


def apply_tier_c(tex_content: str) -> str:
    """Compress skills section by removing trailing comma-separated items."""
    # Light-touch: remove the last skill in each skill-category line
    # This is a heuristic — trim the last comma-separated item in lines containing \textbf{...:}
    lines = tex_content.split("\n")
    new_lines = []
    for line in lines:
        if r"\textbf{" in line and ":" in line and "," in line:
            # Remove last comma-separated segment
            last_comma = line.rfind(",")
            if last_comma > 0:
                # Find the closing brace or end-of-line
                after = line[last_comma:]
                # Only trim if the segment is short (likely a single skill)
                trimmed_segment = after.split("}")[0] if "}" in after else after
                if len(trimmed_segment) < 40:
                    line = line[:last_comma] + line[last_comma + len(trimmed_segment):]
        new_lines.append(line)
    return "\n".join(new_lines)


async def enforce_page_length(output_dir: str, progress_cb) -> bool:
    """
    Post-compilation page enforcement loop.
    Checks page count and applies Tier A -> B -> C reductions until 1 page.

    Returns True  if overfill was detected and reduction tiers were applied
            (caller should skip underfill expansion — a just-compressed resume
            that barely fits on one page must not be re-expanded).
    Returns False if the PDF was already 1 page and nothing was touched.
    """
    pages = await run_in_executor(check_page_count, output_dir)
    if pages <= 1:
        logger.info("PDF is 1 page — no reduction needed")
        return False  # overfill did not fire

    tex_path = os.path.join(output_dir, "Alex_Morgan_Resume.tex")

    with open(tex_path, "r", encoding="utf-8") as f:
        tex_content = f.read()

    def _write_compile_count(tex: str) -> tuple:
        """Write tex, compile, return (compiled_ok, page_count). page_count is a
        sentinel 99 on compile failure so a broken step is never read as '1 page'."""
        with open(tex_path, "w", encoding="utf-8") as fh:
            fh.write(tex)
        ok = run_pdflatex(output_dir)
        return ok, (check_page_count(output_dir) if ok else 99)

    # Tier A — spacing reductions (one sub-step at a time)
    for i, step in enumerate(TIER_A_STEPS):
        await progress_cb(f"Fixing page overflow (Tier {step['name']})", 87 + i)
        logger.info("Applying Tier %s — %s", step["name"], step["desc"])

        candidate = apply_tier_a_step(tex_content, i)
        ok, pages = await run_in_executor(_write_compile_count, candidate)
        if not ok:
            logger.warning("Tier %s broke compilation — reverting that step", step["name"])
            await run_in_executor(_write_compile_count, tex_content)  # restore last good
            continue
        tex_content = candidate
        if pages <= 1:
            logger.info("Tier %s fixed it — now 1 page", step["name"])
            return True

    # Tier B — filler word removal
    await progress_cb("Fixing page overflow (Tier B)", 93)
    logger.info("Applying Tier B — filler word removal")
    candidate = apply_tier_b(tex_content)
    ok, pages = await run_in_executor(_write_compile_count, candidate)
    if not ok:
        logger.warning("Tier B broke compilation — reverting")
        await run_in_executor(_write_compile_count, tex_content)
    else:
        tex_content = candidate
        if pages <= 1:
            logger.info("Tier B fixed it — now 1 page")
            return True

    # Tier C — skills compression
    await progress_cb("Fixing page overflow (Tier C)", 94)
    logger.info("Applying Tier C — skills compression")
    candidate = apply_tier_c(tex_content)
    ok, pages = await run_in_executor(_write_compile_count, candidate)
    if not ok:
        logger.warning("Tier C broke compilation — reverting")
        await run_in_executor(_write_compile_count, tex_content)
    else:
        tex_content = candidate
        if pages <= 1:
            logger.info("Tier C fixed it — now 1 page")
            return True

    pages = await run_in_executor(check_page_count, output_dir)
    logger.warning("All reduction tiers applied but still %d pages — proceeding anyway", pages)
    return True  # overfill fired even if not fully resolved


# ─── Underfill Expansion ──────────────────────────────────────────────────────

UNDERFILL_THRESHOLD = 0.97  # below 97% fill → attempt expansion


def check_page_fill(output_dir: str) -> tuple:
    """
    Compiles a temp copy with \\typeout injected to measure pagetotal and pagegoal.
    Returns (pagetotal_pt, pagegoal_pt). Returns (0.0, 758.835) on failure.
    """
    tex_path = os.path.join(output_dir, "Alex_Morgan_Resume.tex")
    measure_path = os.path.join(output_dir, "_measure.tex")
    try:
        with open(tex_path, "r", encoding="utf-8") as f:
            tex_content = f.read()
        measure_tex = tex_content.replace(
            r"\end{document}",
            r"\typeout{PAGEFILL: pagetotal=\the\pagetotal, pagegoal=\the\pagegoal}" + "\n\\end{document}",
        )
        with open(measure_path, "w", encoding="utf-8") as f:
            f.write(measure_tex)
        result = subprocess.run(
            ["pdflatex", "-interaction=nonstopmode", "_measure.tex"],
            cwd=output_dir, capture_output=True, text=True,
            timeout=PDFLATEX_TIMEOUT,
        )
        # Search stdout+stderr: on some Windows+MiKTeX builds \typeout goes to stderr
        combined_output = result.stdout + "\n" + result.stderr
        match = re.search(
            r"PAGEFILL: pagetotal=([\d.]+)pt, pagegoal=([\d.]+)pt", combined_output
        )
        if match:
            return float(match.group(1)), float(match.group(2))
        # Last resort: try the _measure.log file (pdflatex always writes \typeout there)
        measure_log = os.path.join(output_dir, "_measure.log")
        if os.path.exists(measure_log):
            with open(measure_log, "r", encoding="utf-8", errors="replace") as lf:
                log_text = lf.read()
            match = re.search(
                r"PAGEFILL: pagetotal=([\d.]+)pt, pagegoal=([\d.]+)pt", log_text
            )
            if match:
                return float(match.group(1)), float(match.group(2))
        logger.warning("check_page_fill: could not parse PAGEFILL from stdout, stderr, or log")
        return 0.0, 758.835
    except Exception as exc:
        logger.warning("check_page_fill error: %s", exc)
        return 0.0, 758.835
    finally:
        for suffix in ["_measure.tex", "_measure.pdf", "_measure.aux", "_measure.log", "_measure.out"]:
            p = os.path.join(output_dir, suffix)
            if os.path.exists(p):
                try:
                    os.unlink(p)
                except Exception:
                    pass


def _set_font_size(tex_content: str, size: str) -> str:
    # Replacement must be a function, not a string: re.sub's string-replacement path
    # itself parses backslash escapes (\1, \g<name>, ...), so a literal "\c" from
    # "\changefontsizes" raises `re.error: bad escape \c` instead of substituting.
    # A callable replacement bypasses that parsing entirely.
    return re.sub(r"\\changefontsizes\{[\d.]+pt\}", lambda m: f"\\changefontsizes{{{size}}}", tex_content)


def _current_font_size(tex_content: str) -> float | None:
    """Return the pt value in \\changefontsizes{Xpt}, or None if absent."""
    m = re.search(r"\\changefontsizes\{([\d.]+)pt\}", tex_content)
    return float(m.group(1)) if m else None


# Last-resort content-add prompt for enforce_underfill. Unlike REPAIR_SYSTEM_PROMPT
# (which only fixes named rule violations), this one is explicitly allowed to ADD
# new content — but only through the same tiered priority order the original
# underfill design used (skills -> bullet -> project), and only ever called after
# the free, deterministic font-bump has already been tried and wasn't enough.
UNDERFILL_FILL_SYSTEM_PROMPT = r"""You are a precision LaTeX resume filler. The resume you receive already compiles to exactly one page but has visible whitespace at the bottom. Add content from the approved sources below, in this exact priority order, and STOP as soon as you estimate the page is >=97% full:

1. Project addition (try first): add the most JD-relevant project not already present, from PROJECT PORTFOLIO, formatted exactly as:
   \resumeProjectHeading
     {\textbf{Title} $\mid$ \emph{Tech Stack}}{}
   \resumeItemListStart
     \resumeItem{one bullet: what was built + best outcome/metric}
   \resumeItemListEnd
2. Extra bullet (try if a project addition alone is insufficient or not JD-relevant enough): add exactly ONE extra bullet, chosen from WORK EXPERIENCE POOL. Consider ONLY the two most JD-relevant Experience roles as candidates (the roles carrying the strongest P1/P2 keyword density for this JD) and add the single most JD-relevant unused bullet from whichever of those two roles has the stronger match. Format: \resumeItem{bullet text}
3. Skills (last resort, smallest increments): if the Skills section has fewer than 24 total skills, add the most JD-relevant skills from SKILLS INVENTORY (target 24-36 total). Only add skills that appear verbatim in SKILLS INVENTORY.

Do NOT modify, reorder, or remove any existing content. Do NOT invent metrics or claims. Only use skills/bullets/projects that appear verbatim in the provided sources. Preserve every LaTeX command, spacing macro, and brace exactly as-is; escape all LaTeX reserved characters in anything you add.

""" + GUARDRAILS + r"""

## Output — output EXACTLY this block and nothing else:
<RESUME_TEX>
[complete filled .tex, ready to compile with pdflatex]
</RESUME_TEX>
"""


async def llm_fill_underfill(current_tex: str, sources: dict, jd_text: str, model: str) -> str | None:
    """One governed, last-resort LLM call that adds JD-relevant content (skills ->
    bullet -> project, in that order) to close a page-fill gap the deterministic
    font-bump alone couldn't close. Returns the filled .tex, or None if the call
    or extraction failed — caller keeps whatever it already had."""
    user_msg = (
        "This resume compiles to one page but is under-filled. Add content per the priority order.\n\n"
        f"=== CURRENT RESUME (.tex) ===\n{current_tex}\n\n"
        f"=== SKILLS INVENTORY (tech_skills.md) ===\n{sources.get('tech_skills', '')}\n\n"
        f"=== WORK EXPERIENCE POOL (workexperience.md) ===\n{sources.get('workexperience', '')}\n\n"
        f"=== PROJECT PORTFOLIO (project1.md) ===\n{sources.get('project1', '')}\n\n"
        f"=== JOB DESCRIPTION ===\n{jd_text}"
    )
    try:
        response = await chat_completion(
            model=model,
            messages=[
                {"role": "system", "content": UNDERFILL_FILL_SYSTEM_PROMPT},
                {"role": "user", "content": user_msg},
            ],
            max_tokens=16000,
        )
    except Exception as exc:
        logger.warning("llm_fill_underfill: call failed: %s", exc)
        return None

    filled = extract_tagged(response, "RESUME_TEX") or extract_latex_fallback(response)
    if not filled and r"\documentclass" in response:
        filled = response.strip()
    if not filled:
        logger.warning("llm_fill_underfill: could not extract .tex from response")
        return None
    return filled


async def enforce_underfill(
    output_dir: str,
    sources: dict,
    jd_text: str,
    model: str,
    progress_cb: ProgressCb,
) -> None:
    """
    Post-compile underfill handling. Runs after overfill page-enforcement.

    Escalates only as far as needed, always tracking the best (tex, fill) pair
    seen so far and writing that back to disk at the end — so a failed/worse
    later attempt can never leave a worse file on disk than an earlier success:
      1. Measure fill — if >= UNDERFILL_THRESHOLD, done.
      2. One governed LLM call (llm_fill_underfill) that adds JD-relevant
         content in priority order (project -> bullet -> skills). Kept only
         if it compiles to one page and improves fill; reverted otherwise.
      3. LAST RESORT: font bump — free, deterministic. Steps the font size up
         from whatever it currently is, capped at an absolute 10.0pt ceiling.
         Fires only if step 2 wasn't enough.
    """
    tex_path = os.path.join(output_dir, "Alex_Morgan_Resume.tex")

    def _write_compile(tex: str) -> int:
        """Write tex, compile, return page count. Returns sentinel 99 if the
        compile fails, so a broken candidate is never mistaken for a valid
        1-page result (check_page_count defaults to 1 when the log is missing)."""
        with open(tex_path, "w", encoding="utf-8") as fh:
            fh.write(tex)
        if not run_pdflatex(output_dir):
            logger.warning("enforce_underfill: candidate tex failed to compile")
            return 99
        return check_page_count(output_dir)

    def _fill() -> float:
        pt, pg = check_page_fill(output_dir)
        return (pt / pg) if pg > 0 else 0.0

    # ── Step 0: measure initial fill ─────────────────────────────────────────
    pagetotal, pagegoal = await run_in_executor(check_page_fill, output_dir)
    if pagegoal <= 0:
        logger.warning("enforce_underfill: invalid pagegoal, skipping")
        return

    fill_ratio = pagetotal / pagegoal
    logger.info(
        "Page fill: %.1f%% (%.2fpt / %.2fpt, %.2fpt empty)",
        fill_ratio * 100, pagetotal, pagegoal, pagegoal - pagetotal,
    )

    if fill_ratio >= UNDERFILL_THRESHOLD:
        logger.info("Fill %.1f%% >= %.0f%% — no adjustment needed", fill_ratio * 100, UNDERFILL_THRESHOLD * 100)
        return

    with open(tex_path, "r", encoding="utf-8") as fh:
        original_tex = fh.read()
    best_tex, best_fill = original_tex, fill_ratio

    # ── Step 1: governed LLM content-add call (tried first) ─────────────────
    await progress_cb(f"Fill {fill_ratio*100:.0f}% — adding content", 90)
    logger.info("Fill %.1f%% — trying governed content-add call (project -> bullet -> skills)", fill_ratio * 100)

    filled = await llm_fill_underfill(best_tex, sources, jd_text, model)
    if filled:
        pages = await run_in_executor(_write_compile, filled)
        if pages <= 1:
            new_fill = await run_in_executor(_fill)
            logger.info("After content-add call: fill %.1f%%", new_fill * 100)
            if new_fill > best_fill:
                best_tex, best_fill = filled, new_fill
            else:
                logger.info(
                    "Content-add call did not improve fill (%.1f%% -> %.1f%%) — discarding",
                    best_fill * 100, new_fill * 100,
                )
        else:
            logger.warning("Content-add call output overflowed/failed to compile — discarding")

    # ── Step 2: LAST RESORT — graduated font bump (free, deterministic) ─────
    # Step the font size up in small increments and keep the SMALLEST size that
    # clears the threshold on one page (avoids the over-full/cramped result a
    # single blind jump produces). If no size reaches the threshold before
    # content spills to a 2nd page, keep the largest 1-page fill found. Starts
    # from whatever size the resume (post content-add) currently uses, capped
    # at an absolute 10.0pt ceiling regardless of the starting size.
    if best_fill < UNDERFILL_THRESHOLD:
        cur_size = _current_font_size(best_tex)
        if cur_size is not None:
            await progress_cb(f"Fill {best_fill*100:.0f}% — adjusting font size (last resort)", 92)
            step, ceiling = 0.1, 10.0  # absolute cap, not relative to starting size
            size = cur_size
            base_tex_for_sweep = best_tex
            while size < ceiling - 1e-9:
                size = round(size + step, 2)
                cand = _set_font_size(base_tex_for_sweep, f"{size}pt")
                pages = await run_in_executor(_write_compile, cand)
                if pages > 1:
                    logger.info("Font %.2fpt -> 2 pages — stopping sweep", size)
                    break
                new_fill = await run_in_executor(_fill)
                logger.info("Font %.2fpt -> 1 page, fill %.1f%%", size, new_fill * 100)
                if new_fill > best_fill:
                    best_tex, best_fill = cand, new_fill
                if best_fill >= UNDERFILL_THRESHOLD:
                    logger.info("Font %.2fpt reached target fill %.1f%% — stopping sweep", size, best_fill * 100)
                    break

    # ── Finalize: ensure disk holds the best variant found ───────────────────
    await run_in_executor(_write_compile, best_tex)
    if best_fill >= UNDERFILL_THRESHOLD:
        logger.info("Underfill resolved — fill %.1f%%", best_fill * 100)
    else:
        logger.warning("Underfill not fully resolved — shipping best achievable fill %.1f%%", best_fill * 100)


# ─── Other Helpers ────────────────────────────────────────────────────────────

def cleanup_aux(output_dir: str):
    for ext in [".aux", ".log", ".out"]:
        for f in Path(output_dir).glob(f"*{ext}"):
            try:
                f.unlink()
            except Exception:
                pass


def run_pandoc(output_dir: str, input_file: str, output_file: str) -> bool:
    try:
        subprocess.run(
            ["pandoc", input_file, "-o", output_file],
            cwd=output_dir,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except subprocess.TimeoutExpired:
        logger.warning("pandoc timed out converting %s", input_file)
    out_path = os.path.join(output_dir, output_file)
    return os.path.exists(out_path)


def get_output_dir(company: str, role: str, job_date: str = None) -> str:
    target_date = job_date if job_date else datetime.now().strftime("%Y-%m-%d")
    company_slug = re.sub(r"[^a-z0-9]+", "-", company.lower()).strip("-")
    role_slug = re.sub(r"[^a-z0-9]+", "-", role.lower()).strip("-")
    return os.path.join(OUTPUT_DIR_BASE, f"{company_slug}-{role_slug}-{target_date}")


async def get_or_create_output_dir(job: dict) -> str:
    """
    Always reuse the existing output folder for this job if one exists and is in the correct base dir.
    Only creates a new dated folder if no prior successful task exists.
    This prevents the folder location from changing when files are regenerated on a different day.
    """
    import db as _db
    job_id = job.get("id")
    if job_id:
        tasks = await _db.get_tasks_for_job(job_id)
        # Look for any prior completed task with a recorded output_path
        for t in sorted(tasks, key=lambda x: x.get("started_at", ""), reverse=False):
            if t.get("status") == "done" and t.get("output_path"):
                path = t["output_path"]
                # Resume task stores the dir directly; others store a file path
                if t["task_type"] == "resume":
                    existing_dir = path
                else:
                    existing_dir = os.path.dirname(path)
                
                # IMPORTANT: Only reuse if it's inside the currently configured OUTPUT_DIR_BASE
                # This ensures we don't accidentally reuse old folders from before the path change
                if os.path.isdir(existing_dir) and existing_dir.startswith(OUTPUT_DIR_BASE):
                    logger.info("Reusing existing output dir: %s", existing_dir)
                    return existing_dir
    # No prior folder found (or it was in the old data/ folder) — create a new one
    return get_output_dir(job["company"], job["role"], job.get("date"))


async def run_in_executor(fn, *args):
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, fn, *args)


async def tick_progress(progress_cb: ProgressCb, stage_name: str, start_pct: int, end_pct: int, duration_sec: int):
    """Gradually ticks progress to simulate activity during long LLM calls."""
    try:
        steps = end_pct - start_pct
        if steps <= 0:
            return
        delay = duration_sec / steps
        for i in range(1, steps):
            await asyncio.sleep(delay)
            await progress_cb(stage_name, start_pct + i)
    except asyncio.CancelledError:
        pass


# ─── Deterministic Output Validator ───────────────────────────────────────────
# Mechanically checks the generated .tex against the same rules the prompt states
# (banned words, dashes, skills count + provenance, per-role bullet counts, keyword
# over-repetition). This is the "critic" — cheaper and more reliable than asking the
# model to self-check, and it closes the "analysis.md never validated against .tex"
# gap. On failure it drives ONE targeted repair call with minimal context.

_BANNED_RE = re.compile(
    r"\b(" + "|".join(re.escape(w) for w in BANNED_WORDS) + r")\b", re.IGNORECASE
)

REPAIR_SYSTEM_PROMPT = r"""You are a LaTeX resume fixer. You receive a complete tailored .tex file and a numbered list of specific rule violations. Fix ONLY those violations, with the smallest possible edits. Do NOT restructure, re-tailor, or touch anything not named in the list. Preserve every other line, macro, brace, and metric exactly as-is. Never invent metrics; only use skills/bullets from any provided source lists.

""" + GUARDRAILS + r"""

## Output — output EXACTLY this block and nothing else:
<RESUME_TEX>
[the complete corrected .tex, ready to compile with pdflatex]
</RESUME_TEX>
"""


def _split_top_level(text: str, sep: str = ",") -> list:
    """Split on `sep` only at parenthesis/bracket/brace depth 0 (so a comma inside
    'AWS (S3, EC2)' does not create phantom skills)."""
    parts, depth, buf = [], 0, []
    for ch in text:
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth = max(0, depth - 1)
        if ch == sep and depth == 0:
            parts.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
    if buf:
        parts.append("".join(buf))
    return parts


def _resume_item_texts(tex: str) -> list:
    """Return the brace-matched text inside every \\resumeItem{...} (handles the
    nested \\textbf{...} braces that a naive regex would break on)."""
    items, marker, i = [], r"\resumeItem{", 0
    while True:
        start = tex.find(marker, i)
        if start == -1:
            break
        j = start + len(marker)
        depth, buf = 1, []
        while j < len(tex):
            c = tex[j]
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    break
            buf.append(c)
            j += 1
        items.append("".join(buf))
        i = j + 1
    return items


def _skills_section_text(tex: str) -> str:
    """Return the raw text of the Technical Skills section, or ''. The skills live
    in an itemize block, so stop at the first \\end{itemize} (the Education block
    that follows is NOT wrapped in a \\section, so a section-only boundary would
    swallow it)."""
    m = re.search(
        r"\\section\{[^}]*Skills[^}]*\}(.*?)(?=\\end\{itemize\}|\\section\{|\\end\{document\})",
        tex, re.DOTALL | re.IGNORECASE,
    )
    return m.group(1) if m else ""


def _extract_skills(tex: str) -> list:
    """Return the individual skills listed under Technical Skills."""
    block = _skills_section_text(tex)
    skills = []
    for cm in re.finditer(r"\\textbf\{[^{}]*\}\s*\{?\s*:?\s*([^{}]*?)\}", block):
        for s in _split_top_level(cm.group(1), ","):
            s = s.strip().strip(".").strip()
            if s:
                skills.append(s)
    return skills


def _normalize_skill_text(s: str) -> str:
    """Normalize a skill name for cross-source comparison. The raw LaTeX source
    escapes "&" as "\\&" and line-wraps long skill names (embedding whitespace/
    newlines between words), so a naive substring match on raw text falsely
    reports skills like "Cost \\& Infrastructure\\n    Optimization" as absent
    when compared against analysis.md's clean "Cost & Infrastructure Optimization"."""
    for esc, plain in [("\\&", "&"), ("\\%", "%"), ("\\_", "_"), ("\\$", "$"), ("\\#", "#")]:
        s = s.replace(esc, plain)
    return re.sub(r"\s+", " ", s).strip().lower()


def _skill_phrase_match(a: str, b: str) -> bool:
    """True if normalized skill `a` and `b` refer to the same skill: exact match,
    or one is a whole-word/whole-phrase prefix of the other (e.g. "Asynchronous
    Processing" matching "Asynchronous Processing (Python asyncio)"). Plain
    substring containment is NOT enough — "sql" is a substring of "postgresql"
    but they are distinct skills — so any match must land on a boundary that
    isn't a letter/digit (start/end of string, space, punctuation)."""
    if a == b:
        return True
    shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
    idx = longer.find(shorter)
    if idx == -1:
        return False
    end = idx + len(shorter)
    before_ok = idx == 0 or not longer[idx - 1].isalnum()
    after_ok = end == len(longer) or not longer[end].isalnum()
    return before_ok and after_ok


def _experience_section(tex: str) -> str:
    m = re.search(
        r"\\section\{[^}]*Experience[^}]*\}(.*?)(?=\\section\{|\\end\{document\})",
        tex, re.DOTALL | re.IGNORECASE,
    )
    return m.group(1) if m else ""


def _bullets_per_role(tex: str) -> list:
    """[(subheading_label, bullet_count), ...] for the Experience section, in order."""
    exp = _experience_section(tex)
    if not exp:
        return []
    result = []
    for chunk in re.split(r"\\resumeSubheading", exp)[1:]:
        heads = re.findall(r"\{([^{}]*)\}", chunk[:200])
        label = " ".join(heads[:3])
        result.append((label, chunk.count(r"\resumeItem{")))
    return result


def _analysis_skill_actions(analysis_md: str) -> list:
    """[(skill, ACTION), ...] parsed from the analysis.md skills table."""
    rows = []
    for line in analysis_md.splitlines():
        line = line.strip()
        if not line.startswith("|"):
            continue
        cells = [c.strip() for c in line.strip("|").split("|")]
        if len(cells) < 3:
            continue
        skill, action = cells[0], cells[2].upper()
        if not skill or skill.lower() == "skill" or set(skill) <= set("-: "):
            continue  # header / separator row
        rows.append((skill, action))
    return rows


def _analysis_priorities(analysis_md: str) -> list:
    """The P1/P2 keyword list from the analysis.md 'Top JD priorities' line."""
    m = re.search(r"Top JD priorities.*?:\s*(.+)", analysis_md, re.IGNORECASE)
    if not m:
        return []
    line = re.sub(r"\*\*", "", m.group(1))
    return [p.strip() for p in line.split(",") if p.strip()][:12]


def _role_targets(workexp_md: str) -> list:
    """[(role_key, target_bullet_count), ...] from workexperience.md headers/notes."""
    targets, current = [], None
    for line in workexp_md.splitlines():
        h = re.match(r"^##\s+(.+)$", line)
        if h:
            current = re.split(r"\s+[—–|]\s+", h.group(1))[0].strip()
            continue
        c = re.search(r"[Bb]ase resume bullet count:\s*(\d+)", line)
        if c and current:
            targets.append((current, int(c.group(1))))
            current = None
    return targets


def validate_resume_tex(resume_tex: str, analysis_md: str, sources: dict) -> list:
    """Run all deterministic checks. Returns a list of human-readable violation
    strings (empty = clean). Never raises."""
    violations = []
    try:
        items = _resume_item_texts(resume_tex)

        # 1. Banned words in bullet text
        for it in items:
            for m in _BANNED_RE.finditer(it):
                violations.append(f'BANNED WORD "{m.group(0)}" in bullet: "{it.strip()[:80]}"')

        # 2. Em/en-dashes in bullet text (date ranges live in \resumeSubheading, not here)
        for it in items:
            if "—" in it or "–" in it or "---" in it or re.search(r"(?<!-)--(?!-)", it):
                violations.append(f'DASH in bullet (use commas/periods): "{it.strip()[:80]}"')

        # 3. Skills count within target band
        n_skills = len(_extract_skills(resume_tex))
        if n_skills and not (24 <= n_skills <= 36):
            violations.append(
                f"SKILL COUNT {n_skills} outside target 24-36 "
                f"({'add Strong-Adjacent skills' if n_skills < 24 else 'cut Weak-Adjacent skills'})."
            )

        # 4. Every KEEP/ADD skill in analysis.md actually appears in the resume.
        # Compare NORMALIZED forms on both sides — the raw LaTeX source escapes
        # "&" as "\&" and wraps long skill names across lines (whitespace/newlines
        # between words), so a naive substring search on the raw section text
        # produces false-positive mismatches for any skill containing "&" or long
        # enough to wrap. _skill_phrase_match allows a legitimate abbreviation in
        # either direction (e.g. analysis.md's "Asynchronous Processing" matching
        # the resume's "Asynchronous Processing (Python asyncio)") while rejecting
        # plain substring accidents (e.g. "SQL" must not match "PostgreSQL").
        resume_skills_normalized = [_normalize_skill_text(s) for s in _extract_skills(resume_tex)]
        if resume_skills_normalized:
            for skill, action in _analysis_skill_actions(analysis_md):
                if action not in ("KEEP", "ADD"):
                    continue
                norm_skill = _normalize_skill_text(skill)
                if not any(_skill_phrase_match(norm_skill, rs) for rs in resume_skills_normalized):
                    violations.append(
                        f'ANALYSIS/RESUME MISMATCH: "{skill}" is {action} in analysis.md '
                        f"but is absent from the resume Skills section (add it or drop the row)."
                    )

        # 5. Per-role bullet counts vs workexperience.md targets
        role_counts = _bullets_per_role(resume_tex)
        for role_key, target in _role_targets(sources.get("workexperience", "")):
            tokens = [w for w in re.findall(r"[A-Za-z]+", role_key) if len(w) > 3]
            for label, cnt in role_counts:
                if any(tok.lower() in label.lower() for tok in tokens):
                    if cnt != target:
                        violations.append(
                            f'BULLET COUNT for "{role_key}" is {cnt}, target {target}.'
                        )
                    break

        # 6. P1/P2 keyword over-repetition (>3x) across Experience/Projects bullets
        joined = " ".join(items).lower()
        for kw in _analysis_priorities(analysis_md):
            k = kw.lower()
            if len(k) < 3:
                continue
            cnt = len(re.findall(r"\b" + re.escape(k) + r"\b", joined))
            if cnt > 3:
                violations.append(f'KEYWORD "{kw}" repeated {cnt}x in bullets (max 3).')

    except Exception as exc:
        logger.warning("validate_resume_tex raised (non-fatal): %s", exc)
    return violations[:20]


async def validate_and_repair_resume(
    resume_tex: str,
    analysis_md: str,
    sources: dict,
    model: str,
    progress_cb: ProgressCb,
) -> str:
    """Validate the generated .tex; if it violates rules, make ONE targeted repair
    call with minimal context (only the .tex + the specific violations, plus the
    small source list a fix actually needs). Returns the better of the two texts."""
    violations = validate_resume_tex(resume_tex, analysis_md, sources)
    if not violations:
        logger.info("Validator: resume passed all deterministic checks")
        return resume_tex

    logger.warning("Validator found %d issue(s): %s", len(violations), " | ".join(violations))
    await progress_cb(f"Validating & repairing ({len(violations)} issue(s))", 72)

    numbered = "\n".join(f"{i + 1}. {v}" for i, v in enumerate(violations))
    needs_skills = any(("SKILL" in v) or ("MISMATCH" in v) for v in violations)
    needs_bullets = any("BULLET COUNT" in v for v in violations)

    src_blocks = ""
    if needs_skills:
        src_blocks += (
            "\n\n=== SKILLS INVENTORY (tech_skills.md) — only use skills from this list ===\n"
            + sources.get("tech_skills", "")
        )
    if needs_bullets:
        src_blocks += (
            "\n\n=== WORK EXPERIENCE POOL (workexperience.md) — only use bullets from this pool ===\n"
            + sources.get("workexperience", "")
        )

    user_msg = (
        "Fix these specific violations in the .tex below, with minimal edits:\n"
        f"{numbered}\n\n=== CURRENT RESUME (.tex) ===\n{resume_tex}{src_blocks}"
    )

    try:
        response = await chat_completion(
            model=model,
            messages=[
                {"role": "system", "content": REPAIR_SYSTEM_PROMPT},
                {"role": "user", "content": user_msg},
            ],
            max_tokens=16000,
        )
    except Exception as exc:
        logger.warning("Repair call failed: %s — keeping original tex", exc)
        return resume_tex

    repaired = extract_tagged(response, "RESUME_TEX") or extract_latex_fallback(response)
    if not repaired and r"\documentclass" in response:
        repaired = response.strip()
    if not repaired:
        logger.warning("Repair call: could not extract .tex — keeping original")
        return resume_tex

    remaining = validate_resume_tex(repaired, analysis_md, sources)
    if len(remaining) < len(violations):
        logger.info("Repair reduced issues %d -> %d", len(violations), len(remaining))
        return repaired
    logger.info(
        "Repair did not reduce issues (%d -> %d) — keeping original to avoid regressions",
        len(violations), len(remaining),
    )
    return resume_tex


# ─── Tailor Resume ────────────────────────────────────────────────────────────

@traceable(run_type="chain")
async def tailor_resume(job: dict, task_id: str, progress_cb: ProgressCb) -> str:
    output_dir = await get_or_create_output_dir(job)
    stage_times = {}

    try:
        overall_start = time.perf_counter()
        
        # Stage 1
        stage_start = time.perf_counter()
        await progress_cb("Reading source files", 10)
        sources = await run_in_executor(read_source_files)
        stage_times["read_sources"] = time.perf_counter() - stage_start

        user_msg = f"""Company: {job['company']}
Role: {job['role']}

=== BASE RESUME (alex_morgan_resume.tex) ===
{sources['base_resume']}

=== WORK EXPERIENCE POOL (workexperience.md) ===
{sources['workexperience']}

=== PROJECT PORTFOLIO (project1.md) ===
{sources['project1']}

=== SKILLS INVENTORY (tech_skills.md) ===
{sources['tech_skills']}

=== JOB DESCRIPTION ===
{job.get('jd_text', '')}"""

        # Stage 2 - LLM call (the main bottleneck candidate)
        stage_start = time.perf_counter()
        await progress_cb("Analyzing JD & generating LaTeX (one-shot)", 30)
        ticker = asyncio.create_task(tick_progress(progress_cb, "Analyzing JD & generating LaTeX...", 30, 59, 180))
        response = await chat_completion(
            model=job.get("model", "deepseek/deepseek-v4-flash"),
            messages=[
                {"role": "system", "content": RESUME_SYSTEM_PROMPT},
                {"role": "user", "content": user_msg},
            ],
            max_tokens=16000,
        )
        ticker.cancel()
        stage_times["llm_call"] = time.perf_counter() - stage_start

        # Stage 3
        stage_start = time.perf_counter()
        await progress_cb("Extracting analysis & LaTeX", 60)
        analysis_md = extract_tagged(response, "ANALYSIS_MD")
        resume_tex = extract_tagged(response, "RESUME_TEX")

        if not analysis_md:
            # A reasoning-heavy model occasionally burns its whole output budget on
            # invisible thinking tokens and returns an empty/untagged response.
            # Retry the generation once before giving up.
            logger.warning("<ANALYSIS_MD> tag not found — retrying main generation once")
            _dump_raw_response(response, "resume_pass1_no_analysis", None)
            await progress_cb("Retrying JD analysis & LaTeX generation", 61)
            response = await chat_completion(
                model=job.get("model", "deepseek/deepseek-v4-flash"),
                messages=[
                    {"role": "system", "content": RESUME_SYSTEM_PROMPT},
                    {"role": "user", "content": user_msg},
                ],
                max_tokens=16000,
            )
            analysis_md = extract_tagged(response, "ANALYSIS_MD")
            resume_tex = extract_tagged(response, "RESUME_TEX")

        if not analysis_md:
            _dump_raw_response(response, "resume_retry_no_analysis", None)
            raise ValueError("Failed to extract ATS analysis from the AI response after retry. Please retry or choose a different model.")

        if not resume_tex:
            # Fallback 1 — code fences or raw LaTeX block
            logger.warning("<RESUME_TEX> tag not found — trying fallback extractors")
            resume_tex = extract_latex_fallback(response)

        if not resume_tex:
            # Fallback 2 — minimal extraction retry. Do NOT resend the system prompt,
            # the sources, or the full failed turn (that was ~16K tokens for zero gain);
            # just hand the raw response to a tiny extractor and ask for the .tex only.
            logger.warning("All extractors failed — retrying with a minimal extraction prompt")
            _dump_raw_response(response, "resume_pass1", None)
            await progress_cb("Retrying LaTeX extraction", 62)
            retry_response = await chat_completion(
                model=job.get("model", "deepseek/deepseek-v4-flash"),
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "You extract LaTeX. The text below contains a LaTeX resume somewhere "
                            "inside it. Output ONLY the complete .tex file, starting with "
                            "\\documentclass and ending with \\end{document}. No tags, no fences, "
                            "no commentary."
                        ),
                    },
                    {
                        "role": "user",
                        "content": "Extract the complete .tex from this text:\n\n" + response,
                    },
                ],
                max_tokens=16000,
                temperature=0,
            )
            resume_tex = extract_tagged(retry_response, "RESUME_TEX") or extract_latex_fallback(retry_response)
            if not resume_tex and r"\documentclass" in retry_response:
                resume_tex = retry_response.strip()
            if not resume_tex:
                # Final dump for debugging
                _dump_raw_response(retry_response, "resume_retry", None)
                raise ValueError(
                    "Failed to extract LaTeX resume code from the AI response after retry. "
                    "Raw responses saved to the resumes directory for inspection."
                )
            logger.info("LaTeX successfully extracted after minimal-extraction retry")

        # Stage 3b — Deterministic validation + one targeted repair (before compile)
        resume_tex = await validate_and_repair_resume(
            resume_tex=resume_tex,
            analysis_md=analysis_md,
            sources=sources,
            model=job.get("model", "deepseek/deepseek-v4-flash"),
            progress_cb=progress_cb,
        )

        os.makedirs(output_dir, exist_ok=True)

        with open(os.path.join(output_dir, "analysis.md"), "w", encoding="utf-8") as f:
            f.write(analysis_md)
        with open(os.path.join(output_dir, "Alex_Morgan_Resume.tex"), "w", encoding="utf-8") as f:
            f.write(resume_tex)
        with open(os.path.join(output_dir, "role.md"), "w", encoding="utf-8") as f:
            f.write(job.get("jd_text", ""))
        stage_times["extract_write"] = time.perf_counter() - stage_start

        # Stage 4 — Compile PDF. Hard-fail if the generated .tex does not compile,
        # so a broken/stale PDF is never silently shipped (check_page_count defaults
        # to "1 page" when the log is unparseable, which would otherwise mask this).
        stage_start = time.perf_counter()
        await progress_cb("Compiling PDF", 80)
        compiled_ok = await run_in_executor(run_pdflatex, output_dir)
        if not compiled_ok:
            _dump_raw_response(resume_tex, "resume_tex_compile_fail", output_dir)
            raise ValueError(
                "The tailored LaTeX failed to compile into a valid PDF. "
                "The .tex was saved to the output folder for inspection."
            )
        stage_times["pdflatex_1"] = time.perf_counter() - stage_start

        # Stage 5 — Overfill enforcement (reduce to 1 page if needed)
        stage_start = time.perf_counter()
        await progress_cb("Checking page count", 85)
        overfill_fired = await enforce_page_length(output_dir, progress_cb)
        stage_times["page_enforcement"] = time.perf_counter() - stage_start

        # Stage 5b — Underfill font-bump (skipped only when overfill tiers just ran,
        # because a just-compressed resume that barely fits must not be re-expanded)
        stage_start = time.perf_counter()
        if overfill_fired:
            logger.info("Skipping underfill handling — overfill reduction was applied")
        else:
            try:
                await enforce_underfill(
                    output_dir,
                    sources,
                    job.get("jd_text", ""),
                    job.get("model", "deepseek/deepseek-v4-flash"),
                    progress_cb,
                )
            except Exception as _uf_exc:
                # Underfill expansion failing must never block the user from seeing their PDF.
                # Log and continue — the PDF on disk from Stage 4/5 is still valid.
                logger.warning(
                    "enforce_underfill raised unexpectedly: %s — continuing with current PDF",
                    _uf_exc,
                )
        stage_times["underfill_expansion"] = time.perf_counter() - stage_start

        # Stage 6 — Cleanup
        stage_start = time.perf_counter()
        await progress_cb("Finalising PDF", 95)
        await run_in_executor(cleanup_aux, output_dir)
        stage_times["cleanup"] = time.perf_counter() - stage_start

        # Stage 7 — Done
        stage_start = time.perf_counter()
        await db.update_task(
            task_id,
            status="done",
            output_path=output_dir,
            completed_at=datetime.utcnow().isoformat(),
        )
        await progress_cb("Done", 100)
        stage_times["db_update"] = time.perf_counter() - stage_start

        total_time = time.perf_counter() - overall_start
        logger.info("=== tailor_resume TIMING BREAKDOWN (total=%.2fs) ===", total_time)
        for stage, elapsed in stage_times.items():
            pct = (elapsed / total_time) * 100
            logger.info("  %-20s: %.2fs (%.1f%%)", stage, elapsed, pct)
        logger.info("  %-20s: %.2fs (100.0%%)", "TOTAL", total_time)

        return output_dir

    except Exception as e:
        logger.exception("tailor_resume failed for %s — %s: %s", job.get('company'), job.get('role'), e)
        await db.update_task(task_id, status="error", error_msg=str(e))
        raise


# ─── Cover Letter ─────────────────────────────────────────────────────────────

@traceable(run_type="chain")
async def tailor_cover_letter(job: dict, task_id: str, progress_cb: ProgressCb) -> str:
    output_dir = await get_or_create_output_dir(job)

    try:
        await progress_cb("Reading resume & JD", 10)
        tex_path = os.path.join(output_dir, "Alex_Morgan_Resume.tex")
        try:
            with open(tex_path, "r", encoding="utf-8") as f:
                resume_content = f.read()
        except FileNotFoundError:
            resume_content = "[Resume not yet generated — run Resume tailoring first]"

        # Web search for company research
        await progress_cb("Researching company", 25)
        logger.info("Running company research for: %s", job["company"])
        try:
            research_snippets = await run_in_executor(company_research, job["company"])
        except Exception as exc:
            logger.warning("Company research failed: %s — proceeding without", exc)
            research_snippets = "[Company research unavailable — use your knowledge of the company]"

        user_msg = f"""Company: {job['company']}
Role: {job['role']}

=== TAILORED RESUME ===
{resume_content}

=== JOB DESCRIPTION ===
{job.get('jd_text', '')}

=== COMPANY RESEARCH (from web search) ===
{research_snippets}
"""

        await progress_cb("Drafting cover letter", 50)
        profile = await profile_store.get_profile()
        ticker = asyncio.create_task(tick_progress(progress_cb, "Drafting cover letter...", 50, 74, 120))
        response = await chat_completion(
            model=job.get("model", "deepseek/deepseek-v4-flash"),
            messages=[
                {"role": "system", "content": build_cover_letter_system_prompt(profile)},
                {"role": "user", "content": user_msg},
            ],
            max_tokens=4000,
        )
        ticker.cancel()

        await progress_cb("Converting to DOCX", 75)
        cl_md = extract_tagged(response, "COVER_LETTER_MD")
        if not cl_md:
            raise ValueError("Failed to extract Cover Letter text from the AI response.")
        os.makedirs(output_dir, exist_ok=True)
        md_path = os.path.join(output_dir, "Alex_Morgan_Cover_Letter.md")
        with open(md_path, "w", encoding="utf-8") as f:
            f.write(cl_md)

        await run_in_executor(
            run_pandoc, output_dir, "Alex_Morgan_Cover_Letter.md", "Alex_Morgan_Cover_Letter.docx"
        )

        await progress_cb("Cleanup", 90)
        # Keep the .md file for previewing in the web UI
        logger.info("Preserved cover letter markdown file at %s", md_path)

        out_file = os.path.join(output_dir, "Alex_Morgan_Cover_Letter.docx")
        await db.update_task(
            task_id,
            status="done",
            output_path=out_file,
            completed_at=datetime.utcnow().isoformat(),
        )
        await progress_cb("Done", 100)
        return out_file

    except Exception as e:
        logger.exception("tailor_cover_letter failed for %s — %s: %s", job.get('company'), job.get('role'), e)
        await db.update_task(task_id, status="error", error_msg=str(e))
        raise


# ─── HR Email ─────────────────────────────────────────────────────────────────

@traceable(run_type="chain")
async def tailor_hr_email(job: dict, task_id: str, progress_cb: ProgressCb) -> str:
    output_dir = await get_or_create_output_dir(job)

    try:
        await progress_cb("Reading resume & JD", 15)
        tex_path = os.path.join(output_dir, "Alex_Morgan_Resume.tex")
        try:
            with open(tex_path, "r", encoding="utf-8") as f:
                resume_content = f.read()
        except FileNotFoundError:
            resume_content = "[Resume not yet generated — run Resume tailoring first]"

        # Web search for company research — the email needs a REAL, specific hook
        # to sound genuinely curious instead of generic/invented.
        await progress_cb("Researching company", 25)
        logger.info("Running company research for HR email: %s", job["company"])
        try:
            research_snippets = await run_in_executor(company_research, job["company"])
        except Exception as exc:
            logger.warning("Company research failed: %s — proceeding without", exc)
            research_snippets = "[Company research unavailable — use your knowledge of the company]"

        contact_name = (job.get("contact_name") or "").strip()
        recipient = contact_name if contact_name else "[no specific name known — do NOT use a placeholder name]"

        user_msg = f"""Company: {job['company']}
Role: {job['role']}
Recipient name (if known): {recipient}

=== TAILORED RESUME ===
{resume_content}

=== JOB DESCRIPTION ===
{job.get('jd_text', '')}

=== COMPANY RESEARCH (from web search) ===
{research_snippets}
"""

        await progress_cb("Drafting outreach email", 45)
        profile = await profile_store.get_profile()
        ticker = asyncio.create_task(tick_progress(progress_cb, "Drafting outreach email...", 45, 74, 90))
        response = await chat_completion(
            model=job.get("model", "deepseek/deepseek-v4-flash"),
            messages=[
                {"role": "system", "content": build_hr_email_system_prompt(profile)},
                {"role": "user", "content": user_msg},
            ],
            max_tokens=2000,
        )
        ticker.cancel()

        await progress_cb("Converting to DOCX", 75)
        email_md = extract_tagged(response, "EMAIL_MD")
        if not email_md:
            raise ValueError("Failed to extract HR outreach email text from the AI response.")
        os.makedirs(output_dir, exist_ok=True)
        md_path = os.path.join(output_dir, "Alex_Morgan_Hiring_Manager_Email.md")
        with open(md_path, "w", encoding="utf-8") as f:
            f.write(email_md)

        await run_in_executor(
            run_pandoc, output_dir, "Alex_Morgan_Hiring_Manager_Email.md", "Alex_Morgan_Hiring_Manager_Email.docx"
        )

        await progress_cb("Cleanup", 90)
        # Keep the .md file for previewing in the web UI
        logger.info("Preserved outreach email markdown file at %s", md_path)

        out_file = os.path.join(output_dir, "Alex_Morgan_Hiring_Manager_Email.docx")
        await db.update_task(
            task_id,
            status="done",
            output_path=out_file,
            completed_at=datetime.utcnow().isoformat(),
        )
        await progress_cb("Done", 100)
        return out_file

    except Exception as e:
        logger.exception("tailor_hr_email failed for %s — %s: %s", job.get('company'), job.get('role'), e)
        await db.update_task(task_id, status="error", error_msg=str(e))
        raise
