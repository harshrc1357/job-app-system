"""
Resume Parser — reads the tailored .tex file as primary LLM context.
Falls back to PDF text extraction (PyMuPDF) if .tex is unavailable.

Why .tex over PDF:
  - .tex is already structured text with clear section labels
  - LLM understands LaTeX natively — no conversion needed
  - Smaller than extracted PDF text (no header/footer duplication)
  - Always exists alongside every tailored PDF from the tailoring engine
"""
from __future__ import annotations

import logging
import os
import re

logger = logging.getLogger(__name__)

# Path to base resume as last-resort fallback
_BASE_TEX = os.path.join(
    os.path.dirname(__file__), "..", "..", "data", "alex_morgan_resume.tex"
)
_BASE_TEX = os.path.normpath(_BASE_TEX)


async def get_resume_context(output_dir: str | None) -> str:
    """
    Get resume text for LLM context injection.

    Priority:
      1. Tailored .tex from the job's output directory (best — structured)
      2. Tailored .pdf from the job's output directory (PyMuPDF extraction)
      3. Base .tex from data/alex_morgan_resume.tex (last resort)

    Returns plain text suitable for insertion into LLM system prompts.
    """
    if output_dir:
        # Try .tex first
        tex_path = os.path.join(output_dir, "Alex_Morgan_Resume.tex")
        if os.path.exists(tex_path):
            logger.info("Resume context: using tailored .tex from %s", output_dir)
            return _read_tex(tex_path)

        # Try .pdf fallback
        pdf_path = os.path.join(output_dir, "Alex_Morgan_Resume.pdf")
        if os.path.exists(pdf_path):
            logger.info("Resume context: using tailored .pdf (PyMuPDF) from %s", output_dir)
            return _extract_pdf(pdf_path)

    # Base resume fallback
    if os.path.exists(_BASE_TEX):
        logger.info("Resume context: using base .tex (no tailored version found)")
        return _read_tex(_BASE_TEX)

    logger.warning("Resume context: no resume file found — LLM will have no resume context")
    return ""


def find_resume_files(output_dir: str | None) -> dict:
    """
    Locate all output files for a job's tailored documents.

    Returns:
    {
        "pdf": str | None,           # Path to tailored resume PDF
        "tex": str | None,           # Path to tailored resume .tex
        "cover_letter": str | None,  # Path to tailored cover letter (any format)
    }
    """
    result = {"pdf": None, "tex": None, "cover_letter": None}
    if not output_dir or not os.path.isdir(output_dir):
        return result

    for fname in os.listdir(output_dir):
        fpath = os.path.join(output_dir, fname)
        flower = fname.lower()

        # Resume PDF
        if flower.endswith(".pdf") and "cover" not in flower:
            result["pdf"] = fpath

        # Resume TeX
        if flower.endswith(".tex") and "cover" not in flower:
            result["tex"] = fpath

        # Cover letter — PDF, DOCX, or MD
        if "cover" in flower and (
            flower.endswith(".pdf") or
            flower.endswith(".docx") or
            flower.endswith(".md")
        ):
            result["cover_letter"] = fpath

    return result


# ─── Internal Helpers ─────────────────────────────────────────────────────────

def _read_tex(path: str) -> str:
    """Read a .tex file and return it as-is — LLM handles LaTeX natively."""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read()
    except Exception as exc:
        logger.error("Failed to read .tex file %s: %s", path, exc)
        return ""


def _extract_pdf(path: str) -> str:
    """Extract plain text from PDF using PyMuPDF."""
    try:
        import fitz  # PyMuPDF
        doc = fitz.open(path)
        pages_text = []
        for page in doc:
            pages_text.append(page.get_text("text"))
        doc.close()
        text = "\n".join(pages_text)
        # Clean up excessive whitespace from PDF extraction
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip()
    except ImportError:
        logger.error("PyMuPDF not installed — cannot extract PDF text")
        return ""
    except Exception as exc:
        logger.error("PDF extraction failed for %s: %s", path, exc)
        return ""
