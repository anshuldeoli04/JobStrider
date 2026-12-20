export function escapeRegExp(text = "") {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const DEFAULT_ROLE_TERMS = [
  "software engineer",
  "software developer",
  "backend developer",
  "backend engineer",
  "full stack developer",
  "full stack engineer",
  "frontend developer",
  "frontend engineer",
  "web developer",
  "java developer",
  "python developer",
  "golang developer",
  "c++ developer",
  "systems engineer",
  "sde",
  "swe",
  "developer",
  "engineer",
  "programmer",
  "coder",
  "java",
  "spring",
  "backend",
  "full stack",
  "node",
  "react",
  "python",
];

export function assessQuickFilter(job, config = {}) {
  const title = String(job.role || job.title || "").toLowerCase();
  if (!title) return { pass: false, reason: "empty_title" };

  // 1. Broad non-software / non-tech keyword blocklist using WORD BOUNDARIES (\b...\b)
  const rejectKeywords = [
    "teacher",
    "professor",
    "faculty",
    "trainer",
    "tutor",
    "counselor",
    "sales",
    "seo",
    "content writer",
    "copywriter",
    "shopify",
    "wordpress",
    "telegram",
    "annotator",
    "data entry",
    "telecaller",
    "call center",
    "bpo",
    "accountant",
    "auditor",
    "civil",
    "mechanical",
    "electrical",
    "hardware",
    "embedded",
    "biotech",
    "nurse",
    "receptionist",
    "driver",
    "security guard",
    "chef",
    "graphic designer",
    "graphics designer",
    "video editor",
    "maths expert",
    "stem trainer",
    "it faculty",
    "pharma",
    "pharmacy",
    "pharmacist",
    "qc",
    "quality control",
    "chemist",
    "retail",
    "store manager",
    "cashier",
    "marketing",
    "business development",
  ];

  for (const kw of rejectKeywords) {
    const rx = new RegExp(`\\b${escapeRegExp(kw).replace(/\\s+/g, "\\s+")}\\b`, "i");
    if (rx.test(title)) {
      return { pass: false, reason: `blocked_keyword:${kw}` };
    }
  }

  // 2. Senior / managerial title patterns
  const seniorPatterns = [
    /\bsenior\b/i,
    /\b(sr\.?|snr)\b/i,
    /\bstaff\b/i,
    /\blead\b/i,
    /\bprincipal\b/i,
    /\bmanager\b/i,
    /\bdirector\b/i,
    /\bhead\b/i,
    /\barchitect\b/i,
    /\bvp\b/i,
    /\bsolutions?\s+architect\b/i,
    /\b(sde[- ]?(?:2|ii|3|iii)|swe[- ]?(?:2|ii|3|iii)|software engineer (?:2|ii|3|iii))\b/i,
    /\b(engineer|developer|sde|mts)\s+(?:2|ii|3|iii|iv)\b/i,
    /\blevel\s+(?:2|ii|3|iii)\b/i,
    /\brecruiter\b/i,
    /\bhr\b/i,
  ];

  for (const pattern of seniorPatterns) {
    if (pattern.test(title)) {
      return { pass: false, reason: `senior_role:${pattern.source}` };
    }
  }

  // 3. Technical discipline blocklist unless explicitly requested in config.target_roles or config.search_profiles
  const targetRolesLower = [
    ...(config.target_roles || []),
    ...(config.search_profiles || config.searchProfiles || []),
  ].join(" ").toLowerCase();

  const disciplineChecks = [
    { key: "support", pattern: /\b(support\s+(engineer|desk|specialist)|customer\s+support|tech(nical)?\s+support|it\s+support|desktop\s+support)\b/i },
    { key: "qa", pattern: /\b(qa\s+(engineer|tester|analyst)|quality\s+assurance|manual\s+tester|test\s+(engineer|lead)|wlan\s+testing)\b/i },
    { key: "devops", pattern: /\b(devops|sre|site\s+reliability|cloud\s+infrastructure|network\s+engineer|system\s+administrator|sysadmin)\b/i },
    { key: "salesforce", pattern: /\b(salesforce\s+(developer|admin|consultant|architect)|salesforce)\b/i },
    { key: "sap", pattern: /\b(sap\b|oracle\s+dba|database\s+administrator)\b/i },
    { key: "security", pattern: /\b(security\s+(engineer|analyst|operations)|soc\s+analyst|cyber\s*security)\b/i },
  ];

  for (const check of disciplineChecks) {
    if (!targetRolesLower.includes(check.key) && check.pattern.test(title)) {
      return { pass: false, reason: `excluded_discipline:${check.key}` };
    }
  }

  // 4. Role Terms vs Level Terms: A title passes ONLY if it matches a role term!
  const roleTerms = Array.isArray(config.role_terms) && config.role_terms.length > 0
    ? config.role_terms
    : DEFAULT_ROLE_TERMS;

  const matchedRoleTerm = roleTerms.find((term) => {
    const rx = new RegExp(`\\b${escapeRegExp(String(term).toLowerCase()).replace(/\\s+/g, "\\s+")}\\b`, "i");
    return rx.test(title);
  });

  if (!matchedRoleTerm) {
    return { pass: false, reason: "missing_role_term" };
  }

  return { pass: true, reason: null };
}

export function passesAutoQuickFilter(job, config = {}) {
  return assessQuickFilter(job, config).pass;
}
