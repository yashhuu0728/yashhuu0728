import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "config.json");
const DATA_DIR = path.join(__dirname, "data");
const OUTPUT_PATH = path.join(DATA_DIR, "github.json");
const GRAPHQL_ENDPOINT = "https://api.github.com/graphql";
const REST_ENDPOINT = "https://api.github.com";

const USER_QUERY = `
  query ProfileSummary($login: String!, $from: DateTime!, $to: DateTime!) {
    user(login: $login) {
      login
      name
      followers {
        totalCount
      }
      pullRequests(states: [OPEN, CLOSED, MERGED]) {
        totalCount
      }
      issues(states: [OPEN, CLOSED]) {
        totalCount
      }
      repositories(ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
        totalCount
      }
      contributionsCollection(from: $from, to: $to) {
        totalCommitContributions
        restrictedContributionsCount
        totalPullRequestContributions
        totalIssueContributions
        totalPullRequestReviewContributions
        contributionCalendar {
          totalContributions
          weeks {
            firstDay
            contributionDays {
              date
              contributionCount
              contributionLevel
              weekday
            }
          }
        }
      }
    }
  }
`;

const REPOS_QUERY = `
  query UserRepos($login: String!, $cursor: String) {
    user(login: $login) {
      repositories(
        ownerAffiliations: OWNER
        isFork: false
        privacy: PUBLIC
        first: 100
        after: $cursor
        orderBy: { field: UPDATED_AT, direction: DESC }
      ) {
        totalCount
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          name
          stargazerCount
          languages(first: 15, orderBy: { field: SIZE, direction: DESC }) {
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

const LANGUAGE_COLOR_MAP = {
  JavaScript: "#f1e05a",
  TypeScript: "#3178c6",
  Python: "#3572A5",
  Java: "#b07219",
  C: "#555555",
  "C++": "#f34b7d",
  HTML: "#e34c26",
  CSS: "#563d7c",
  Shell: "#89e051",
  Go: "#00ADD8",
  Rust: "#dea584",
};

function formatShortDate(isoDate) {
  if (!isoDate) return "";
  const d = new Date(`${isoDate}T00:00:00Z`);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatRangeLabel(start, end) {
  if (!start) return "No activity yet";
  if (!end || start === end) return formatShortDate(start);
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  const sameYear = s.getUTCFullYear() === e.getUTCFullYear();
  const sStr = s.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
  const eStr = formatShortDate(end);
  return `${sStr} – ${eStr}`;
}

export function computeStreaks(calendar) {
  const days = [];
  for (const week of calendar?.weeks || []) {
    for (const day of week.contributionDays || []) {
      days.push({
        date: day.date,
        count: Number(day.contributionCount || 0),
        level: day.contributionLevel || "NONE",
      });
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));

  let longest = 0;
  let longestStart = null;
  let longestEnd = null;
  let run = 0;
  let runStart = null;
  let activeDays = 0;

  for (const day of days) {
    if (day.count > 0) {
      activeDays += 1;
      if (run === 0) runStart = day.date;
      run += 1;
      if (run >= longest) {
        longest = run;
        longestStart = runStart;
        longestEnd = day.date;
      }
    } else {
      run = 0;
      runStart = null;
    }
  }

  // Current streak: allow today to be 0 if user hasn't committed yet today
  let current = 0;
  let currentStart = null;
  let currentEnd = null;
  if (days.length > 0) {
    let idx = days.length - 1;
    if (days[idx].count === 0 && idx > 0 && days[idx - 1].count > 0) {
      idx -= 1;
    }
    if (days[idx].count > 0) {
      currentEnd = days[idx].date;
      while (idx >= 0 && days[idx].count > 0) {
        currentStart = days[idx].date;
        current += 1;
        idx -= 1;
      }
    }
  }

  return {
    totalContributions: Number(calendar?.totalContributions || 0),
    activeDays,
    current,
    currentRange: formatRangeLabel(currentStart, currentEnd),
    longest,
    longestRange: formatRangeLabel(longestStart, longestEnd),
    calendarRange:
      days.length > 0
        ? formatRangeLabel(days[0].date, days[days.length - 1].date)
        : "Last 12 months",
  };
}

function aggregateLanguages(repos) {
  const totals = new Map();
  let grandTotal = 0;

  for (const repo of repos) {
    for (const edge of repo.languages?.edges || []) {
      const name = edge?.node?.name;
      const size = Number(edge?.size || 0);
      if (!name || size <= 0) continue;
      const existing = totals.get(name) || {
        name,
        size: 0,
        color: edge.node.color || LANGUAGE_COLOR_MAP[name] || "#58a6ff",
      };
      existing.size += size;
      totals.set(name, existing);
      grandTotal += size;
    }
  }

  return Array.from(totals.values())
    .sort((a, b) => b.size - a.size)
    .map((lang) => ({
      name: lang.name,
      size: lang.size,
      color: lang.color,
      percent: grandTotal > 0 ? Number(((lang.size / grandTotal) * 100).toFixed(1)) : 0,
    }));
}

async function graphql(token, query, variables = {}) {
  const res = await fetch(GRAPHQL_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "yashhuu0728-profile-cards",
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub GraphQL API failed (${res.status}): ${text}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(
      `GitHub GraphQL errors: ${json.errors.map((e) => e.message).join("; ")}`
    );
  }
  return json.data;
}

async function fetchAllRepos(token, login) {
  const repos = [];
  let cursor = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const data = await graphql(token, REPOS_QUERY, { login, cursor });
    const connection = data?.user?.repositories;
    if (!connection) break;
    for (const node of connection.nodes || []) {
      if (node) repos.push(node);
    }
    hasNextPage = Boolean(connection.pageInfo?.hasNextPage);
    cursor = connection.pageInfo?.endCursor ?? null;
  }

  return repos;
}

async function restGet(token, endpoint) {
  const res = await fetch(`${REST_ENDPOINT}${endpoint}`, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: "application/vnd.github+json",
      "User-Agent": "yashhuu0728-profile-cards",
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub REST API failed (${res.status}) for ${endpoint}`);
  }
  return res.json();
}

async function fetchViaRestFallback(token, config) {
  const username = config.username;
  const user = await restGet(token, `/users/${encodeURIComponent(username)}`);
  const repos = await restGet(
    token,
    `/users/${encodeURIComponent(username)}/repos?per_page=100&type=owner&sort=updated`
  );
  const nonForks = Array.isArray(repos) ? repos.filter((r) => !r.fork) : [];
  const stars = nonForks.reduce((sum, r) => sum + Number(r.stargazers_count || 0), 0);

  const langTotals = new Map();
  let totalBytes = 0;
  for (const repo of nonForks.slice(0, 20)) {
    try {
      const langs = await restGet(
        token,
        `/repos/${encodeURIComponent(username)}/${encodeURIComponent(repo.name)}/languages`
      );
      for (const [lang, bytes] of Object.entries(langs || {})) {
        const size = Number(bytes || 0);
        if (size <= 0) continue;
        langTotals.set(lang, (langTotals.get(lang) || 0) + size);
        totalBytes += size;
      }
    } catch {
      // Skip inaccessible language endpoints
    }
  }

  const languages = Array.from(langTotals.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([name, size]) => ({
      name,
      size,
      color: LANGUAGE_COLOR_MAP[name] || "#58a6ff",
      percent: totalBytes > 0 ? Number(((size / totalBytes) * 100).toFixed(1)) : 0,
    }));

  const fallbackCalendar = buildFallbackCalendar(0);
  return {
    fetchedAt: new Date().toISOString(),
    isFallback: true,
    source: "rest-fallback",
    username: user.login || username,
    name: user.name || config.name,
    stats: {
      stars,
      commits: 0,
      pullRequests: 0,
      issues: 0,
      repos: Number(user.public_repos ?? nonForks.length),
      followers: Number(user.followers || 0),
    },
    streaks: computeStreaks(fallbackCalendar),
    calendar: fallbackCalendar,
    languages: languages.length ? languages : buildFallbackLanguages(),
  };
}

function buildFallbackCalendar(seed = 728) {
  let state = seed >>> 0;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  // Start 52 weeks ago aligned to Sunday
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - 363);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());

  const weeks = [];
  let totalContributions = 0;
  const cursor = new Date(start);

  for (let w = 0; w < 52; w++) {
    const contributionDays = [];
    const firstDay = cursor.toISOString().slice(0, 10);
    for (let d = 0; d < 7; d++) {
      const dateStr = cursor.toISOString().slice(0, 10);
      let count = 0;
      if (cursor <= today && seed !== 0) {
        const recentBoost = w >= 48 ? 0.85 : w >= 40 ? 0.62 : 0.45;
        if (rand() < recentBoost) {
          const r = rand();
          count = r > 0.88 ? 8 : r > 0.65 ? 5 : r > 0.35 ? 3 : 1;
        }
      }
      totalContributions += count;
      const level =
        count === 0
          ? "NONE"
          : count <= 2
            ? "FIRST_QUARTILE"
            : count <= 4
              ? "SECOND_QUARTILE"
              : count <= 6
                ? "THIRD_QUARTILE"
                : "FOURTH_QUARTILE";
      contributionDays.push({
        date: dateStr,
        contributionCount: count,
        contributionLevel: level,
        weekday: d,
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    weeks.push({ firstDay, contributionDays });
  }

  return { totalContributions, weeks };
}

function buildFallbackLanguages() {
  return [
    { name: "JavaScript", size: 62000, color: "#f1e05a", percent: 44.2 },
    { name: "Python", size: 32000, color: "#3572A5", percent: 22.8 },
    { name: "HTML", size: 18500, color: "#e34c26", percent: 13.2 },
    { name: "CSS", size: 13200, color: "#563d7c", percent: 9.4 },
    { name: "Java", size: 8800, color: "#b07219", percent: 6.3 },
    { name: "C++", size: 5750, color: "#f34b7d", percent: 4.1 },
  ];
}

export function buildFallbackData(config) {
  const calendar = buildFallbackCalendar(728);
  const streaks = computeStreaks(calendar);
  return {
    fetchedAt: new Date().toISOString(),
    isFallback: true,
    source: "sample-fallback",
    username: config.username,
    name: config.name,
    stats: {
      stars: 1,
      commits: Math.max(streaks.totalContributions - 14, 120),
      pullRequests: 8,
      issues: 6,
      repos: 4,
      followers: 3,
    },
    streaks,
    calendar,
    languages: buildFallbackLanguages(),
  };
}

async function main() {
  const config = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  const username = config.username;
  if (!username) {
    throw new Error("profile/config.json is missing 'username'.");
  }

  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  let payload;

  if (!token) {
    console.log(
      "GITHUB_TOKEN not set; generating fallback sample data at profile/data/github.json for local dry-run."
    );
    payload = buildFallbackData(config);
  } else {
    try {
      const to = new Date();
      const from = new Date(to);
      from.setUTCFullYear(from.getUTCFullYear() - 1);
      from.setUTCDate(from.getUTCDate() + 1);

      console.log(`Fetching live GitHub stats for @${username} via GraphQL...`);
      const summaryData = await graphql(token, USER_QUERY, {
        login: username,
        from: from.toISOString(),
        to: to.toISOString(),
      });

      const user = summaryData?.user;
      if (!user) {
        throw new Error(`GitHub user '${username}' not found.`);
      }

      const repos = await fetchAllRepos(token, username);
      const stars = repos.reduce((sum, r) => sum + Number(r.stargazerCount || 0), 0);
      const languages = aggregateLanguages(repos);
      const cc = user.contributionsCollection;
      const calendar = cc.contributionCalendar;
      const streaks = computeStreaks(calendar);

      payload = {
        fetchedAt: new Date().toISOString(),
        isFallback: false,
        source: "github-graphql",
        username: user.login,
        name: user.name || config.name,
        stats: {
          stars,
          commits:
            Number(cc.totalCommitContributions || 0) +
            Number(cc.restrictedContributionsCount || 0),
          pullRequests: Number(user.pullRequests?.totalCount || 0),
          issues: Number(user.issues?.totalCount || 0),
          repos: Number(user.repositories?.totalCount ?? repos.length),
          followers: Number(user.followers?.totalCount || 0),
        },
        streaks,
        calendar,
        languages: languages.length ? languages : buildFallbackLanguages(),
      };
    } catch (err) {
      console.warn(`GraphQL fetch failed (${err.message}); attempting REST fallback...`);
      try {
        payload = await fetchViaRestFallback(token, config);
      } catch (restErr) {
        console.warn(`REST fallback failed (${restErr.message}); using sample fallback data.`);
        payload = buildFallbackData(config);
      }
    }
  }

  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(OUTPUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(
    `Saved GitHub data (${payload.source}) to ${path.relative(process.cwd(), OUTPUT_PATH)}.`
  );
  console.log(
    `Stats: stars=${payload.stats.stars}, commits=${payload.stats.commits}, prs=${payload.stats.pullRequests}, issues=${payload.stats.issues}, repos=${payload.stats.repos}, followers=${payload.stats.followers}`
  );
  console.log(
    `Streaks: current=${payload.streaks.current}d, longest=${payload.streaks.longest}d, total=${payload.streaks.totalContributions}`
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
