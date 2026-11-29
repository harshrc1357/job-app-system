from services import field_mapper


class TestNormalizeLabel:
    def test_strips_punctuation_and_case(self):
        assert field_mapper.normalize_label("First Name*") == "first name"
        assert field_mapper.normalize_label("  Email:  ") == "email"


class TestMatchFieldToProfilePath:
    def test_exact_alias_match(self):
        result = field_mapper.match_field_to_profile_path("First Name")
        assert result is not None
        path, score = result
        assert path == "identity.first_name"
        assert score == 1.0

    def test_question_style_label_matches(self):
        result = field_mapper.match_field_to_profile_path("What is your email address?")
        assert result is not None
        path, score = result
        assert path == "identity.email"
        assert score >= 0.6

    def test_work_auth_question_matches(self):
        result = field_mapper.match_field_to_profile_path(
            "Are you legally authorized to work in the United States?"
        )
        assert result is not None
        path, _ = result
        assert path == "work_authorization.authorized_us"

    def test_linkedin_matches_links_path(self):
        result = field_mapper.match_field_to_profile_path("LinkedIn URL")
        assert result is not None
        assert result[0] == "links.linkedin"

    def test_unrelated_open_ended_question_returns_none(self):
        result = field_mapper.match_field_to_profile_path(
            "Why do you want to work at this company?"
        )
        assert result is None

    def test_empty_label_returns_none(self):
        assert field_mapper.match_field_to_profile_path("") is None

    def test_name_hint_used_when_label_empty(self):
        result = field_mapper.match_field_to_profile_path("", name="last_name")
        assert result is not None
        assert result[0] == "identity.last_name"


class TestGetProfileValue:
    def test_resolves_nested_dict_path(self):
        profile = {"identity": {"first_name": "Alex"}}
        assert field_mapper.get_profile_value(profile, "identity.first_name") == "Alex"

    def test_resolves_list_index(self):
        profile = {"work_history": [{"company": "Ticker"}]}
        assert field_mapper.get_profile_value(profile, "work_history.0.company") == "Ticker"

    def test_missing_list_index_returns_none(self):
        profile = {"work_history": []}
        assert field_mapper.get_profile_value(profile, "work_history.0.company") is None

    def test_missing_key_returns_none(self):
        profile = {"identity": {}}
        assert field_mapper.get_profile_value(profile, "identity.nonexistent") is None

    def test_non_numeric_index_into_list_returns_none(self):
        profile = {"work_history": [{"company": "Ticker"}]}
        assert field_mapper.get_profile_value(profile, "work_history.company") is None
