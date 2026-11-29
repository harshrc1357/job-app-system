import json

from models import ExtensionField
from services import field_classifier


def _fail_if_called(*args, **kwargs):
    raise AssertionError("chat_completion should not have been called for a deterministic field")


class TestComputeFieldSignature:
    def test_stable_across_identical_fields(self):
        f1 = ExtensionField(label="First Name", name="first_name", field_type="text")
        f2 = ExtensionField(label="First Name", name="first_name", field_type="text")
        assert field_classifier.compute_field_signature(f1) == field_classifier.compute_field_signature(f2)

    def test_normalizes_label_case_and_whitespace(self):
        f1 = ExtensionField(label="First Name*", name="first_name", field_type="text")
        f2 = ExtensionField(label="  first name  ", name="first_name", field_type="text")
        assert field_classifier.compute_field_signature(f1) == field_classifier.compute_field_signature(f2)

    def test_differs_for_different_labels(self):
        f1 = ExtensionField(label="First Name", name="fn", field_type="text")
        f2 = ExtensionField(label="Last Name", name="ln", field_type="text")
        assert field_classifier.compute_field_signature(f1) != field_classifier.compute_field_signature(f2)


class TestClassifyFieldDeterministic:
    async def test_resume_upload_field_is_static_without_llm(self, monkeypatch):
        monkeypatch.setattr(field_classifier, "chat_completion", _fail_if_called)
        field = ExtensionField(label="Upload your resume", field_type="file")
        result = await field_classifier.classify_field(field)
        assert result.action == "static"
        assert result.static_value == "file_upload:resume"

    async def test_cover_letter_upload_field_is_static_without_llm(self, monkeypatch):
        monkeypatch.setattr(field_classifier, "chat_completion", _fail_if_called)
        field = ExtensionField(label="Cover Letter", field_type="file")
        result = await field_classifier.classify_field(field)
        assert result.static_value == "file_upload:cover_letter"

    async def test_deterministic_label_maps_to_profile_without_llm(self, monkeypatch):
        monkeypatch.setattr(field_classifier, "chat_completion", _fail_if_called)
        field = ExtensionField(label="First Name", field_type="text")
        result = await field_classifier.classify_field(field)
        assert result.action == "profile"
        assert result.profile_path == "identity.first_name"


class TestClassifyFieldLLMFallback:
    async def test_unmapped_field_calls_llm_and_parses_qa_action(self, monkeypatch):
        async def fake_chat_completion(**kwargs):
            return json.dumps({"action": "qa", "question": "Why do you want to work here?"})

        monkeypatch.setattr(field_classifier, "chat_completion", fake_chat_completion)
        field = ExtensionField(label="Why do you want to work here?", field_type="textarea")
        result = await field_classifier.classify_field(field)
        assert result.action == "qa"
        assert result.question == "Why do you want to work here?"

    async def test_llm_error_falls_back_to_qa_with_low_confidence(self, monkeypatch):
        async def failing_chat_completion(**kwargs):
            raise RuntimeError("network error")

        monkeypatch.setattr(field_classifier, "chat_completion", failing_chat_completion)
        field = ExtensionField(label="Some unusual custom question", field_type="textarea")
        result = await field_classifier.classify_field(field)
        assert result.action == "qa"
        assert result.confidence < 0.5

    async def test_llm_invalid_action_falls_back_to_skip(self, monkeypatch):
        async def fake_chat_completion(**kwargs):
            return json.dumps({"action": "not_a_real_action"})

        monkeypatch.setattr(field_classifier, "chat_completion", fake_chat_completion)
        field = ExtensionField(label="Some unusual custom question", field_type="text")
        result = await field_classifier.classify_field(field)
        assert result.action == "skip"


class TestGetOrClassifyCaching:
    async def test_second_call_hits_cache_and_skips_llm(self, test_db, monkeypatch):
        call_count = {"n": 0}

        async def fake_chat_completion(**kwargs):
            call_count["n"] += 1
            return json.dumps({"action": "qa", "question": "Custom question?"})

        monkeypatch.setattr(field_classifier, "chat_completion", fake_chat_completion)

        field = ExtensionField(label="Some custom unmapped question", field_type="text")
        first = await field_classifier.get_or_classify("greenhouse", [field])
        second = await field_classifier.get_or_classify("greenhouse", [field])

        assert call_count["n"] == 1
        assert first[0].action == second[0].action == "qa"
        assert first[0].from_cache is False
        assert second[0].from_cache is True

    async def test_different_ats_does_not_share_cache(self, test_db, monkeypatch):
        async def fake_chat_completion(**kwargs):
            return json.dumps({"action": "static", "static_value": "true"})

        monkeypatch.setattr(field_classifier, "chat_completion", fake_chat_completion)
        field = ExtensionField(label="Some custom unmapped question", field_type="text")
        greenhouse_result = await field_classifier.get_or_classify("greenhouse", [field])
        lever_result = await field_classifier.get_or_classify("lever", [field])
        assert greenhouse_result[0].from_cache is False
        assert lever_result[0].from_cache is False
