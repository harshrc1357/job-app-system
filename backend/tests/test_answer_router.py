from models import LLMAnswer
from services import answer_router


class FakeLLM:
    """Stand-in LLMDecisionLayer — records calls instead of hitting OpenRouter."""

    def __init__(self, answer="grounded answer", confidence=0.78, needs_human=False):
        self.answer = answer
        self.confidence = confidence
        self.needs_human = needs_human
        self.calls = []
        self._resume_tex = ""
        self._jd_text = ""

    def set_context(self, resume_tex, jd_text):
        self._resume_tex = resume_tex
        self._jd_text = jd_text

    async def generate_answer(self, field):
        self.calls.append({"field": field})
        return LLMAnswer(
            answer=self.answer, confidence=self.confidence, mode="thinking",
            needs_human=self.needs_human,
        )


class TestGenerateGroundedAnswer:
    async def test_answerable_question_returns_llm_assisted(self):
        llm = FakeLLM(answer="fresh grounded answer", confidence=0.78)
        result = await answer_router.generate_grounded_answer(
            "Why do you want this job?", resume_tex="resume tex", jd_text="jd text", llm=llm
        )
        assert result["tier"] == "llm_assisted"
        assert result["answer"] == "fresh grounded answer"
        assert len(llm.calls) == 1
        assert llm._resume_tex == "resume tex"
        assert llm._jd_text == "jd text"

    async def test_resume_only_context_still_gets_llm_answer(self):
        llm = FakeLLM(answer="grounded from resume only")
        result = await answer_router.generate_grounded_answer(
            "Some novel question", resume_tex="tex", jd_text="", llm=llm
        )
        assert result["tier"] == "llm_assisted"
        assert result["answer"] == "grounded from resume only"
        assert len(llm.calls) == 1

    async def test_no_context_at_all_skips_without_calling_llm(self):
        """No resume_tex/jd_text at all (job not tailored yet) => nothing to
        ground an LLM answer in, so skip the field entirely."""
        llm = FakeLLM()
        result = await answer_router.generate_grounded_answer(
            "Some obscure question", resume_tex="", jd_text="", llm=llm
        )
        assert result["tier"] == "skip"
        assert result["answer"] == ""
        assert llm.calls == []

    async def test_needs_human_becomes_skip(self):
        """LLM flags needs_human (personal question not supported by the
        resume) => skip the field and move on — no HITL blocking."""
        llm = FakeLLM(needs_human=True)
        result = await answer_router.generate_grounded_answer(
            "Are you married?", resume_tex="tex", jd_text="jd", llm=llm
        )
        assert result["tier"] == "skip"
        assert result["answer"] == ""
        assert result["confidence"] == 0.0
        assert len(llm.calls) == 1

    async def test_empty_answer_becomes_skip(self):
        """An empty answer (e.g. salary question with no salary in the JD)
        is treated as a skip even when needs_human wasn't set."""
        llm = FakeLLM(answer="", needs_human=False)
        result = await answer_router.generate_grounded_answer(
            "Expected salary?", resume_tex="tex", jd_text="jd", llm=llm
        )
        assert result["tier"] == "skip"
        assert result["answer"] == ""
