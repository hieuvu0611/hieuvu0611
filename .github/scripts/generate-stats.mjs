import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.GITHUB_USERNAME || "hieuvu0611";
const TOKEN = process.env.GITHUB_TOKEN || "";

const LANG_FALLBACK_COLORS = {
  TypeScript: "#3178C6",
  Rust: "#DEA584",
  Go: "#00ADD8",
  JavaScript: "#F1E05A",
  Dart: "#00B4AB",
  Python: "#3572A5",
  Shell: "#89E051",
  HTML: "#E34C26",
  CSS: "#563D7C",
};

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatNumber(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return new Intl.NumberFormat("en-US").format(Number(n));
}

async function githubFetch(url, options = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": `${USERNAME}-profile-stats`,
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} for ${url}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchStatsGraphQL() {
  if (!TOKEN) throw new Error("GITHUB_TOKEN is required for GraphQL");

  const query = `
    query($username: String!) {
      user(login: $username) {
        followers {
          totalCount
        }
        contributionsCollection {
          totalCommitContributions
          totalPullRequestContributions
          totalIssueContributions
          restrictedContributionsCount
          contributionCalendar {
            totalContributions
          }
        }
        repositories(
          first: 100
          ownerAffiliations: OWNER
          isFork: false
          privacy: PUBLIC
        ) {
          totalCount
          nodes {
            stargazerCount
            forkCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges {
                size
                node {
                  name
                  color
                }
              }
            }
          }
        }
      }
    }
  `;

  const payload = await githubFetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { username: USERNAME } }),
  });

  if (payload.errors?.length) {
    throw new Error(payload.errors.map((e) => e.message).join("; "));
  }

  const user = payload.data?.user;
  if (!user) throw new Error(`User ${USERNAME} not found in GraphQL`);

  const cc = user.contributionsCollection || {};
  const repos = user.repositories?.nodes || [];
  const langTotals = new Map();

  let totalStars = 0;
  for (const repo of repos) {
    totalStars += repo.stargazerCount || 0;
    for (const edge of repo.languages?.edges || []) {
      const name = edge.node?.name;
      if (!name) continue;
      const prev = langTotals.get(name) || {
        name,
        size: 0,
        color: edge.node?.color || LANG_FALLBACK_COLORS[name] || "#6366F1",
      };
      prev.size += edge.size || 0;
      langTotals.set(name, prev);
    }
  }

  return {
    totalContributions: cc.contributionCalendar?.totalContributions ?? null,
    totalCommits: cc.totalCommitContributions ?? null,
    totalPRs: cc.totalPullRequestContributions ?? null,
    publicRepos: user.repositories?.totalCount ?? repos.length,
    totalStars,
    followers: user.followers?.totalCount ?? 0,
    languages: Array.from(langTotals.values()),
  };
}

async function fetchStatsREST() {
  const user = await githubFetch(`https://api.github.com/users/${USERNAME}`);
  const repos = await githubFetch(
    `https://api.github.com/users/${USERNAME}/repos?per_page=100&type=owner`
  );

  const ownPublicRepos = repos.filter((r) => !r.fork);
  let totalStars = 0;
  const langTotals = new Map();

  for (const repo of ownPublicRepos) {
    totalStars += repo.stargazers_count || 0;
    try {
      const langs = await githubFetch(repo.languages_url);
      for (const [name, bytes] of Object.entries(langs)) {
        const prev = langTotals.get(name) || {
          name,
          size: 0,
          color: LANG_FALLBACK_COLORS[name] || "#6366F1",
        };
        prev.size += Number(bytes) || 0;
        langTotals.set(name, prev);
      }
    } catch {
      // Ignore single repo language fetch failures
    }
  }

  return {
    totalContributions: null,
    totalCommits: null,
    totalPRs: null,
    publicRepos: ownPublicRepos.length,
    totalStars,
    followers: user.followers ?? 0,
    languages: Array.from(langTotals.values()),
  };
}

function topLanguages(rawLanguages) {
  const sorted = [...rawLanguages].sort((a, b) => b.size - a.size);
  const totalBytes = sorted.reduce((sum, l) => sum + l.size, 0);
  if (totalBytes <= 0) return [];

  return sorted.slice(0, 6).map((lang) => ({
    ...lang,
    percent: (lang.size / totalBytes) * 100,
  }));
}

function renderSvg(stats, theme) {
  const isDark = theme === "dark";
  const palette = isDark
    ? {
        cardBg: "#090D16",
        cardBorder: "#1E293B",
        divider: "#1E293B",
        header: "#818CF8",
        label: "#94A3B8",
        value: "#F8FAFC",
        muted: "#64748B",
        barBg: "#111827",
      }
    : {
        cardBg: "#FFFFFF",
        cardBorder: "#CBD5E1",
        divider: "#E2E8F0",
        header: "#4F46E5",
        label: "#475569",
        value: "#0F172A",
        muted: "#64748B",
        barBg: "#E2E8F0",
      };

  const metrics = [
    { label: "Contributions (12m)", value: formatNumber(stats.totalContributions), x: 28, y: 82 },
    { label: "Commits (12m)", value: formatNumber(stats.totalCommits), x: 214, y: 82 },
    { label: "Pull Requests (12m)", value: formatNumber(stats.totalPRs), x: 400, y: 82 },
    { label: "Public Repos", value: formatNumber(stats.publicRepos), x: 28, y: 152 },
    { label: "Total Stars", value: formatNumber(stats.totalStars), x: 214, y: 152 },
    { label: "Followers", value: formatNumber(stats.followers), x: 400, y: 152 },
  ];

  const metricsXml = metrics
    .map(
      (m) => `
      <text x="${m.x}" y="${m.y}" fill="${palette.label}" font-size="12" font-weight="500">${escapeXml(m.label)}</text>
      <text x="${m.x}" y="${m.y + 30}" fill="${palette.value}" font-size="24" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">${escapeXml(m.value)}</text>`
    )
    .join("");

  const langs = topLanguages(stats.languages);
  const barWidth = 532;
  let currentX = 640;
  const barSegments = langs
    .map((lang, idx) => {
      const remaining = 640 + barWidth - currentX;
      const w =
        idx === langs.length - 1
          ? Math.max(0, remaining)
          : Math.max(2, (lang.percent / 100) * barWidth);
      const seg = `<rect x="${currentX.toFixed(1)}" y="64" width="${w.toFixed(1)}" height="10" fill="${escapeXml(lang.color)}" />`;
      currentX += w;
      return seg;
    })
    .join("");

  const langLegend = langs
    .map((lang, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = col === 0 ? 640 : 918;
      const y = 112 + row * 34;
      const pct = `${lang.percent.toFixed(1)}%`;
      return `
      <circle cx="${x + 5}" cy="${y - 4}" r="5" fill="${escapeXml(lang.color)}" />
      <text x="${x + 18}" y="${y}" fill="${palette.value}" font-size="13.5" font-weight="600">${escapeXml(lang.name)}</text>
      <text x="${x + 242}" y="${y}" text-anchor="end" fill="${palette.label}" font-size="13" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">${escapeXml(pct)}</text>`;
    })
    .join("");

  const emptyLangFallback =
    langs.length === 0
      ? `<text x="640" y="120" fill="${palette.muted}" font-size="13">No public repository language data yet.</text>`
      : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 220" width="1200" height="220" role="img" aria-label="GitHub Activity and Top Languages for ${escapeXml(USERNAME)}">
  <defs>
    <clipPath id="lang-bar-clip-${theme}">
      <rect x="640" y="64" width="${barWidth}" height="10" rx="5" />
    </clipPath>
  </defs>

  <g font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif">
    <!-- Left Card: GitHub Activity -->
    <rect x="1" y="1" width="586" height="218" rx="16" fill="${palette.cardBg}" stroke="${palette.cardBorder}" stroke-width="1.5" />
    <text x="28" y="34" fill="${palette.header}" font-size="12" font-weight="700" letter-spacing="1.2">GITHUB ACTIVITY</text>
    <text x="560" y="34" text-anchor="end" fill="${palette.muted}" font-size="11.5" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">@${escapeXml(USERNAME)}</text>
    <line x1="28" y1="48" x2="560" y2="48" stroke="${palette.divider}" stroke-width="1" />
    ${metricsXml}

    <!-- Right Card: Top Languages -->
    <rect x="613" y="1" width="586" height="218" rx="16" fill="${palette.cardBg}" stroke="${palette.cardBorder}" stroke-width="1.5" />
    <text x="640" y="34" fill="${palette.header}" font-size="12" font-weight="700" letter-spacing="1.2">TOP LANGUAGES</text>
    <text x="1172" y="34" text-anchor="end" fill="${palette.muted}" font-size="11.5" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace">public repos</text>
    <line x1="640" y1="48" x2="1172" y2="48" stroke="${palette.divider}" stroke-width="1" />

    <rect x="640" y="64" width="${barWidth}" height="10" rx="5" fill="${palette.barBg}" />
    <g clip-path="url(#lang-bar-clip-${theme})">
      ${barSegments}
    </g>
    ${langLegend}
    ${emptyLangFallback}
  </g>
</svg>
`;
}

async function main() {
  let stats;
  try {
    stats = await fetchStatsGraphQL();
  } catch (err) {
    console.warn(`GraphQL stats failed (${err.message}); falling back to REST API.`);
    stats = await fetchStatsREST();
  }

  const outDir = path.resolve("dist");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "stats-dark.svg"), renderSvg(stats, "dark"), "utf8");
  fs.writeFileSync(path.join(outDir, "stats-light.svg"), renderSvg(stats, "light"), "utf8");
  console.log("Generated dist/stats-dark.svg and dist/stats-light.svg");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
