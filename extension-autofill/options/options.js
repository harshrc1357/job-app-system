const DEFAULT_BASE_URL = "http://localhost:8000";

function el(id) {
  return document.getElementById(id);
}

function fillForm(profile, backendBaseUrl) {
  el("backendBaseUrl").value = backendBaseUrl || DEFAULT_BASE_URL;

  const i = profile.identity || {};
  el("i_first_name").value = i.first_name || "";
  el("i_last_name").value = i.last_name || "";
  el("i_full_name").value = i.full_name || "";
  el("i_email").value = i.email || "";
  el("i_phone").value = i.phone || "";
  el("i_city").value = i.city || "";
  el("i_state").value = i.state || "";
  el("i_postal_code").value = i.postal_code || "";
  el("i_country").value = i.country || "";

  const l = profile.links || {};
  el("l_linkedin").value = l.linkedin || "";
  el("l_github").value = l.github || "";
  el("l_portfolio").value = l.portfolio || "";

  const edu = (profile.education && profile.education[0]) || {};
  el("e_school").value = edu.school || "";
  el("e_degree").value = edu.degree || "";
  el("e_field_of_study").value = edu.field_of_study || "";
  el("e_end_date").value = edu.end_date || "";

  const wh = (profile.work_history && profile.work_history[0]) || {};
  el("wh_company").value = wh.company || "";
  el("wh_title").value = wh.title || "";
  el("wh_location").value = wh.location || "";
  el("wh_start_date").value = wh.start_date || "";
  el("wh_end_date").value = wh.end_date || "";
  el("wh_is_current").checked = !!wh.is_current;

  renderCustomAnswers(profile.custom_answers || []);

  const w = profile.work_authorization || {};
  el("w_authorized_us").checked = !!w.authorized_us;
  el("w_requires_sponsorship").checked = !!w.requires_sponsorship;
  el("w_us_citizen_or_pr").checked = !!w.us_citizen_or_pr;
  el("w_visa_status").value = w.visa_status || "";
  el("w_sponsorship_detail").value = w.sponsorship_detail || "";

  const q = profile.eeo || {};
  el("q_gender").value = q.gender || "";
  el("q_race_ethnicity").value = q.race_ethnicity || "";
  el("q_veteran_status").value = q.veteran_status || "";
  el("q_disability_status").value = q.disability_status || "";
  el("q_hispanic_or_latino").checked = !!q.hispanic_or_latino;
  el("q_decline_to_answer").checked = !!q.decline_to_answer;

  el("s_salary_expectation").value = profile.salary_expectation || "";
  el("s_notice_period").value = profile.notice_period || "";
  el("s_how_heard").value = profile.how_heard || "";
  el("s_willing_to_relocate").checked = profile.willing_to_relocate !== false;
  el("s_open_to_remote").checked = profile.open_to_remote !== false;
}

function readForm(existingProfile) {
  return {
    ...existingProfile,
    identity: {
      ...existingProfile.identity,
      first_name: el("i_first_name").value,
      last_name: el("i_last_name").value,
      full_name: el("i_full_name").value,
      email: el("i_email").value,
      phone: el("i_phone").value,
      city: el("i_city").value,
      state: el("i_state").value,
      postal_code: el("i_postal_code").value,
      country: el("i_country").value,
    },
    links: {
      ...existingProfile.links,
      linkedin: el("l_linkedin").value,
      github: el("l_github").value,
      portfolio: el("l_portfolio").value,
    },
    education: [
      {
        ...(existingProfile.education && existingProfile.education[0]),
        school: el("e_school").value,
        degree: el("e_degree").value,
        field_of_study: el("e_field_of_study").value,
        end_date: el("e_end_date").value,
      },
      ...((existingProfile.education || []).slice(1)),
    ],
    work_history: [
      {
        ...(existingProfile.work_history && existingProfile.work_history[0]),
        company: el("wh_company").value,
        title: el("wh_title").value,
        location: el("wh_location").value,
        start_date: el("wh_start_date").value,
        end_date: el("wh_end_date").value,
        is_current: el("wh_is_current").checked,
      },
      ...((existingProfile.work_history || []).slice(1)),
    ],
    custom_answers: readCustomAnswers(),
    work_authorization: {
      ...existingProfile.work_authorization,
      authorized_us: el("w_authorized_us").checked,
      requires_sponsorship: el("w_requires_sponsorship").checked,
      us_citizen_or_pr: el("w_us_citizen_or_pr").checked,
      visa_status: el("w_visa_status").value,
      sponsorship_detail: el("w_sponsorship_detail").value,
    },
    eeo: {
      ...existingProfile.eeo,
      gender: el("q_gender").value,
      race_ethnicity: el("q_race_ethnicity").value,
      veteran_status: el("q_veteran_status").value,
      disability_status: el("q_disability_status").value,
      hispanic_or_latino: el("q_hispanic_or_latino").checked,
      decline_to_answer: el("q_decline_to_answer").checked,
    },
    salary_expectation: el("s_salary_expectation").value,
    notice_period: el("s_notice_period").value,
    how_heard: el("s_how_heard").value,
    willing_to_relocate: el("s_willing_to_relocate").checked,
    open_to_remote: el("s_open_to_remote").checked,
  };
}

// ─── Others / custom answers (dynamic rows) ───────────────────────────────

function addCustomAnswerRow(label = "", answer = "") {
  const list = el("customAnswersList");
  const row = document.createElement("div");
  row.className = "ca-row";
  const q = document.createElement("textarea");
  q.className = "ca-q";
  q.placeholder = "Question / field label";
  q.value = label;
  const a = document.createElement("textarea");
  a.className = "ca-a";
  a.placeholder = "Answer";
  a.value = answer;
  const fields = document.createElement("div");
  fields.className = "ca-fields";
  fields.append(q, a);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "ca-remove";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => row.remove());
  row.append(fields, remove);
  list.appendChild(row);
}

function renderCustomAnswers(answers) {
  el("customAnswersList").innerHTML = "";
  for (const entry of answers || []) {
    addCustomAnswerRow(entry.label || "", entry.answer || "");
  }
}

function readCustomAnswers() {
  const rows = Array.from(document.querySelectorAll("#customAnswersList .ca-row"));
  return rows
    .map((row) => ({
      label: row.querySelector(".ca-q").value.trim(),
      answer: row.querySelector(".ca-a").value.trim(),
    }))
    .filter((e) => e.label && e.answer);
}

el("addCustomAnswerBtn").addEventListener("click", () => addCustomAnswerRow());

let currentProfile = null;

async function init() {
  const { profile, backendBaseUrl } = await chrome.storage.local.get(["profile", "backendBaseUrl"]);
  currentProfile = profile || emptyProfile();
  fillForm(currentProfile, backendBaseUrl);

  // Refresh from backend in the background in case it changed elsewhere.
  const refreshed = await chrome.runtime.sendMessage({ type: "SP_REFRESH_CACHES" });
  if (refreshed && refreshed.ok) {
    const { profile: freshProfile } = await chrome.storage.local.get("profile");
    if (freshProfile) {
      currentProfile = freshProfile;
      fillForm(currentProfile, backendBaseUrl);
    }
  }
}

function emptyProfile() {
  return {
    identity: {}, work_history: [{}], education: [{}], work_authorization: {}, eeo: {}, links: {},
    salary_expectation: "", notice_period: "", how_heard: "", willing_to_relocate: true, open_to_remote: true,
    custom_answers: [],
  };
}

document.getElementById("profileForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const statusEl = el("status");
  statusEl.textContent = "Saving…";

  await chrome.storage.local.set({ backendBaseUrl: el("backendBaseUrl").value.trim() || DEFAULT_BASE_URL });

  const updated = readForm(currentProfile);
  const response = await chrome.runtime.sendMessage({ type: "SP_SAVE_PROFILE", payload: { profile: updated } });
  if (response && response.ok) {
    currentProfile = response.profile;
    statusEl.textContent = "Saved.";
  } else {
    statusEl.textContent = `Error: ${(response && response.error) || "unknown"}`;
  }
  setTimeout(() => (statusEl.textContent = ""), 3000);
});

init();
