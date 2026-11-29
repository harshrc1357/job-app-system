"""
Company research via DuckDuckGo for cover-letter generation.

Runs the 3 targeted queries specified in tailor-resume-quick SKILL.md:
  1. "{company}" engineering blog
  2. "{company}" product launch OR announcement 2025 2026
  3. "{company}" tech stack OR infrastructure OR open source

Returns concatenated top snippets (~500 words max).
"""

import logging
from duckduckgo_search import DDGS

logger = logging.getLogger(__name__)

# Maximum total characters to return (roughly 500 words)
_MAX_CHARS = 3000


def _run_search(query: str, max_results: int = 3) -> list[dict]:
    """Run a single DuckDuckGo text search and return result dicts."""
    try:
        with DDGS() as ddgs:
            results = list(ddgs.text(query, max_results=max_results))
        return results
    except Exception as exc:
        logger.warning("DuckDuckGo search failed for query=%s: %s", query, exc)
        return []


def company_research(company: str) -> str:
    """
    Perform 3 targeted searches about *company* and return concatenated
    snippets suitable for injecting into the cover-letter LLM prompt.
    """
    queries = [
        f'"{company}" engineering blog',
        f'"{company}" product launch OR announcement 2025 2026',
        f'"{company}" tech stack OR infrastructure OR open source',
    ]

    all_snippets: list[str] = []
    seen_urls: set[str] = set()

    for i, query in enumerate(queries, 1):
        logger.info("Company research query %d/3: %s", i, query)
        results = _run_search(query, max_results=3)
        for r in results:
            url = r.get("href", r.get("link", ""))
            if url in seen_urls:
                continue
            seen_urls.add(url)
            title = r.get("title", "")
            body = r.get("body", "")
            if title or body:
                all_snippets.append(f"- [{title}]({url}): {body}")

    combined = "\n".join(all_snippets)

    # Truncate to keep within token budget
    if len(combined) > _MAX_CHARS:
        combined = combined[:_MAX_CHARS] + "\n... (truncated)"

    logger.info("Company research returned %d snippets (%d chars) for %s",
                len(all_snippets), len(combined), company)
    return combined

def salary_research(job_title: str, location: str) -> str:
    """
    Search DuckDuckGo for the average salary of a specific role in a specific location.
    Returns concatenated snippets.
    """
    if not job_title:
        return ""
    
    # User requested: if remote, use Austin's location
    if not location or "remote" in location.lower():
        location = "Austin, TX"
        
    query = f'average salary for "{job_title}" in {location}'
    logger.info("Salary research query: %s", query)
    
    results = _run_search(query, max_results=3)
    all_snippets = []
    
    for r in results:
        title = r.get("title", "")
        body = r.get("body", "")
        if title or body:
            all_snippets.append(f"{title}: {body}")
            
    return "\n".join(all_snippets)
