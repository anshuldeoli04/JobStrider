/**
 * JobStrider Outreach & Follow-Up Copilot
 * Identifies quiet/stale applications and drafts professional, non-generic
 * follow-up emails, LinkedIn recruiter connection notes, and cover notes.
 */

/**
 * Finds applications that have gone quiet without a status change.
 * @param {Array<object>} applications - List of application objects
 * @param {number} [daysThreshold=10] - Days without update to be considered stale
 * @returns {Array<object>} Applications needing follow-up
 */
export function findStaleApplications(applications = [], daysThreshold = 10) {
  const now = Date.now();
  const msThreshold = daysThreshold * 24 * 60 * 60 * 1000;

  return applications.filter((app) => {
    // Only track open applications
    const status = (app.status || "applied").toLowerCase();
    const isOpen = ["applied", "submitted", "screening", "pending"].includes(status);
    if (!isOpen) return false;

    // Check application date
    const dateStr = app.applied_at || app.date_applied || app.timestamp || app.created_at || app.updated_at;
    if (!dateStr) return false;

    const appliedTime = new Date(dateStr).getTime();
    if (Number.isNaN(appliedTime)) return false;

    return now - appliedTime >= msThreshold;
  });
}

/**
 * Generates a concise, high-conversion follow-up email draft.
 * @param {object} params
 * @param {string} params.candidateName
 * @param {string} params.company
 * @param {string} params.role
 * @param {string} [params.submissionDate]
 * @param {string} [params.keyStrength]
 * @returns {{ subject: string, body: string }}
 */
function normalizeCandidateName(candidateName) {
  const trimmed = String(candidateName || "").trim();
  if (!trimmed || trimmed.toLowerCase() === "candidate") return "";
  return trimmed;
}

function truncateAtWordBoundary(text, maxLen = 300) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, Math.max(0, maxLen - 3));
  const lastSpace = slice.lastIndexOf(" ");
  const boundary = lastSpace > 40 ? slice.slice(0, lastSpace) : slice;
  return `${boundary.trimEnd()}...`;
}

export function generateFollowUpEmail({
  candidateName = "",
  company = "Company",
  role = "Software Engineer",
  submissionDate = "earlier this month",
  keyStrength = "",
}) {
  const cleanName = normalizeCandidateName(candidateName);
  const subject = cleanName
    ? `Following up: ${role} Application — ${cleanName}`
    : `Following up: ${role} Application`;

  const cleanStrength = String(keyStrength || "").trim().replace(/[.!?]+$/, "");
  const isSentenceLike =
    cleanStrength.length > 55 ||
    /[.;]/.test(cleanStrength) ||
    /^(the\s+)?(candidate|applicant|you|i)\b/i.test(cleanStrength) ||
    /\b(has|have|had|built|created|developed|demonstrated|shows|proficient|strong)\b/i.test(cleanStrength);

  const strengthLine = !cleanStrength
    ? " I remain very enthusiastic about the opportunity to contribute to your engineering team."
    : isSentenceLike
      ? ` Given my background (${cleanStrength}), I remain very enthusiastic about contributing to your engineering team.`
      : ` I remain particularly excited about how my hands-on background in ${cleanStrength} can contribute to your engineering goals.`;

  const signOff = cleanName ? `Warm regards,\n${cleanName}` : "Warm regards,";

  const body = `Hi ${company} Hiring Team,

I hope you are having a productive week.

I am following up on my application for the ${role} position submitted ${submissionDate}.${strengthLine}

I would welcome the opportunity to connect for a brief conversation regarding how my technical skills and project experience align with your team's current roadmap.

Thank you very much for your time and consideration.

${signOff}`;

  return { subject, body };
}

/**
 * Generates a LinkedIn invitation message strictly constrained to LinkedIn's 300-char limit.
 * @param {object} params
 * @returns {string} Text message under 300 characters
 */
export function generateLinkedInNote({
  candidateName = "",
  company = "Company",
  role = "Software Engineer",
}) {
  const cleanName = normalizeCandidateName(candidateName);
  const signOff = cleanName ? ` Best, ${cleanName}` : "";
  const fullNote = `Hi! I recently applied for the ${role} role at ${company}. I'm excited about your engineering mission and would love to connect with your team.${signOff}`;
  if (fullNote.length <= 300) return fullNote;

  const conciseNote = `Hi! I applied for ${role} at ${company} and would love to connect with your team.${signOff}`;
  if (conciseNote.length <= 300) return conciseNote;

  return truncateAtWordBoundary(conciseNote, 300);
}

/**
 * Generates a clean 3-paragraph tailored cover note.
 */
export function generateCoverNote({
  candidateName = "",
  company = "Company",
  role = "Software Engineer",
  skills = [],
  fitSummary = "",
}) {
  const cleanName = normalizeCandidateName(candidateName);
  const skillList = skills.slice(0, 4).join(", ") || "full-stack development";
  const signOff = cleanName ? `Sincerely,\n${cleanName}` : "Sincerely,";

  return `Dear ${company} Hiring Team,

I am writing to express my strong enthusiasm for the ${role} opening at ${company}. With a practical foundation in ${skillList}, I build reliable, high-performance software and am eager to bring this rigor to your engineering team.

${fitSummary ? fitSummary + " " : ""}Throughout my projects and technical work, I have focused on building clean, well-tested APIs, scalable architectures, and maintainable user experiences. I thrive in collaborative environments where performance, engineering ownership, and rapid iteration are prioritized.

I would love to discuss how my skill set and problem-solving approach can support ${company}'s upcoming milestones. Thank you for your time and review.

${signOff}`;
}

export default {
  findStaleApplications,
  generateFollowUpEmail,
  generateLinkedInNote,
  generateCoverNote,
};
