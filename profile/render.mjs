import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFallbackData, computeStreaks } from "./fetch.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(__dirname, "config.json");
const DATA_PATH = path.join(__dirname, "data", "github.json");
const CARDS_DIR = path.join(__dirname, "cards");

const AVATAR_CANDIDATES = [
  { ext: ".jpeg", mime: "image/jpeg" },
  { ext: ".jpg", mime: "image/jpeg" },
  { ext: ".png", mime: "image/png" },
];

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtNum(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return num.toLocaleString("en-US");
}

function wrapText(text, maxChars, maxLines = 2) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines = [];
  let line = "";

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= maxChars) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word;
      if (lines.length === maxLines - 1) {
        // Fill remaining words into last line
        const restIdx = words.indexOf(word);
        const remaining = words.slice(restIdx).join(" ");
        if (remaining.length > maxChars) {
          lines.push(`${remaining.slice(0, maxChars - 1).trimEnd()}…`);
        } else {
          lines.push(remaining);
        }
        return lines;
      }
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, maxLines);
}

function estimatePillWidth(label, fontSize = 11.5, padX = 24) {
  // Slightly conservative character width estimate for Inter/system sans
  const widthPerChar = fontSize * 0.56;
  let total = 0;
  for (const ch of String(label)) {
    if ("ilIj1.,:;!|()".includes(ch)) total += widthPerChar * 0.55;
    else if ("mwMW@%&".includes(ch)) total += widthPerChar * 1.32;
    else if (ch === " ") total += widthPerChar * 0.5;
    else if (ch >= "A" && ch <= "Z") total += widthPerChar * 1.1;
    else total += widthPerChar;
  }
  return Math.ceil(total + padX);
}

function formatUpdatedTimestamp(isoString) {
  const d = isoString ? new Date(isoString) : new Date();
  const datePart = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${datePart} · ${hh}:${mm} UTC`;
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function loadAvatarDataUri(basename) {
  for (const candidate of AVATAR_CANDIDATES) {
    const filePath = path.join(ROOT_DIR, `${basename}${candidate.ext}`);
    if (await fileExists(filePath)) {
      const buf = await readFile(filePath);
      return {
        filename: `${basename}${candidate.ext}`,
        dataUri: `data:${candidate.mime};base64,${buf.toString("base64")}`,
      };
    }
  }
  return null;
}

async function loadStatsData(config) {
  if (await fileExists(DATA_PATH)) {
    try {
      const parsed = JSON.parse(await readFile(DATA_PATH, "utf8"));
      if (parsed && parsed.stats && parsed.calendar) {
        return {
          ...parsed,
          streaks: parsed.streaks || computeStreaks(parsed.calendar),
        };
      }
    } catch (err) {
      console.warn(`Could not read ${DATA_PATH}: ${err.message}; falling back to sample data.`);
    }
  }
  console.log("No cached profile/data/github.json found; using fallback sample data.");
  return buildFallbackData(config);
}

// Inline crisp 16x16 / 24x24 micro-icons (zero external dependencies)
const ICONS = {
  star: (color) =>
    `<path d="M8 .9l2.18 4.42 4.88.71-3.53 3.44.83 4.86L8 12.04l-4.36 2.29.83-4.86L.94 6.03l4.88-.71L8 .9z" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round"/>`,
  commit: (color) =>
    `<circle cx="8" cy="8" r="2.6" fill="none" stroke="${color}" stroke-width="1.4"/><path d="M1.2 8h4.2M10.6 8h4.2" stroke="${color}" stroke-width="1.4" stroke-linecap="round"/>`,
  pr: (color) =>
    `<circle cx="4" cy="3.5" r="1.8" fill="none" stroke="${color}" stroke-width="1.4"/><circle cx="4" cy="12.5" r="1.8" fill="none" stroke="${color}" stroke-width="1.4"/><circle cx="12" cy="12.5" r="1.8" fill="none" stroke="${color}" stroke-width="1.4"/><path d="M4 5.3v5.4M12 10.7V6.4a2.4 2.4 0 0 0-2.4-2.4H8.2M9.6 2.4L7.8 4l1.8 1.6" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  issue: (color) =>
    `<circle cx="8" cy="8" r="6" fill="none" stroke="${color}" stroke-width="1.4"/><circle cx="8" cy="8" r="1.4" fill="${color}"/>`,
  repo: (color) =>
    `<path d="M3 2.8A1.3 1.3 0 0 1 4.3 1.5h8.4v11.2H4.3A1.3 1.3 0 0 0 3 14V2.8z" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round"/><path d="M3 12.7c0-.7.6-1.2 1.3-1.2h8.4v2.8H4.3A1.3 1.3 0 0 1 3 13v-.3z" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round"/>`,
  users: (color) =>
    `<circle cx="6.2" cy="5.4" r="2.3" fill="none" stroke="${color}" stroke-width="1.35"/><path d="M1.8 13.5c.3-2.3 2.1-3.8 4.4-3.8s4.1 1.5 4.4 3.8" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round"/><path d="M10.7 4a2.1 2.1 0 0 1 0 4M12.2 10c1.4.4 2.2 1.6 2.4 3.2" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round"/>`,
  terminal: (color) =>
    `<path d="M2.6 4.2l3.6 3.8-3.6 3.8M8 12h5.4" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
  shield: (color) =>
    `<path d="M8 1.5l5.2 2v4.3c0 3.2-2.2 5.6-5.2 6.7-3-1.1-5.2-3.5-5.2-6.7V3.5L8 1.5z" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round"/><path d="M5.7 8.1l1.5 1.5 3.1-3.2" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  folder: (color) =>
    `<path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3.1l1.5 1.8h5A1.2 1.2 0 0 1 14 6v6a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 12V4.2z" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round"/>`,
  arrowUpRight: (color) =>
    `<path d="M5 11L11 5M6.2 5H11v4.8" fill="none" stroke="${color}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  flame: (color) =>
    `<path d="M8.6 1.5c.4 2-.5 3.2-1.7 4.4C5.4 7.4 4.2 8.7 4.2 10.6a3.8 3.8 0 0 0 7.6 0c0-1.6-.8-2.9-1.8-3.8-.1 1-.6 1.7-1.4 2-.1-1.8.6-3.7 0-7.3z" fill="none" stroke="${color}" stroke-width="1.35" stroke-linejoin="round"/>`,
  trophy: (color) =>
    `<path d="M4.5 2.5h7v3.3a3.5 3.5 0 0 1-7 0V2.5zM4.5 4H2.7a1.5 1.5 0 0 0 1.8 2.4M11.5 4h1.8a1.5 1.5 0 0 1-1.8 2.4M8 9.3v3M5.3 13.5h5.4" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  github: (color) =>
    `<path d="M8 1.5a6.5 6.5 0 0 0-2.05 12.67c.32.06.44-.14.44-.31v-1.1c-1.8.39-2.18-.87-2.18-.87-.29-.75-.72-.95-.72-.95-.59-.4.04-.39.04-.39.65.04 1 .67 1 .67.58.99 1.52.71 1.89.54.06-.42.23-.71.41-.87-1.44-.16-2.95-.72-2.95-3.2 0-.71.25-1.29.67-1.74-.07-.16-.29-.82.06-1.71 0 0 .54-.17 1.78.67a6.2 6.2 0 0 1 3.24 0c1.24-.84 1.78-.67 1.78-.67.35.89.13 1.55.06 1.71.42.45.67 1.03.67 1.74 0 2.49-1.52 3.04-2.96 3.2.23.2.44.6.44 1.21v1.79c0 .17.12.37.44.31A6.5 6.5 0 0 0 8 1.5z" fill="${color}"/>`,
  globe: (color) =>
    `<circle cx="8" cy="8" r="6" fill="none" stroke="${color}" stroke-width="1.35"/><path d="M2.2 8h11.6M8 2c1.7 1.8 2.5 3.8 2.5 6S9.7 12.2 8 14C6.3 12.2 5.5 10.2 5.5 8S6.3 3.8 8 2z" fill="none" stroke="${color}" stroke-width="1.25"/>`,
  linkedin: (color) =>
    `<rect x="2" y="2" width="12" height="12" rx="2" fill="none" stroke="${color}" stroke-width="1.35"/><path d="M5.2 6.8v4.1M5.2 4.8v.1M7.9 10.9V8.5a1.5 1.5 0 0 1 3 0v2.4M7.9 6.8v4.1" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  mail: (color) =>
    `<rect x="1.8" y="3.3" width="12.4" height="9.4" rx="1.6" fill="none" stroke="${color}" stroke-width="1.35"/><path d="M2.4 4.3L8 8.6l5.6-4.3" fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
};

function icon(name, x, y, size, color) {
  const fn = ICONS[name] || ICONS.repo;
  const scale = (size / 16).toFixed(4);
  return `<g transform="translate(${x}, ${y}) scale(${scale})">${fn(color)}</g>`;
}

function svgShell(width, height, title, mode, defs, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" role="img" aria-label="${escapeXml(title)}" data-theme="${mode}">
  <title>${escapeXml(title)}</title>
  <defs>
    ${defs}
  </defs>
  ${body}
</svg>
`;
}

function cardSurface(width, height, p, opts = {}) {
  const rx = opts.rx ?? 12;
  const bg = opts.bg ?? p.surface;
  const border = opts.border ?? p.border;
  return `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="${bg}" stroke="${border}" stroke-width="1"/>`;
}

// 1. Header Card (880 x 210)
function renderHeader(config, avatar, mode) {
  const w = 880;
  const h = 210;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;
  const avatarCx = 776;
  const avatarCy = 105;
  const avatarR = 62;

  const gridId = `header-grid-${mode}`;
  const clipId = `avatar-clip-${mode}`;
  const gradId = `avatar-grad-${mode}`;
  const accentGradId = `header-accent-${mode}`;
  const glowId = `header-glow-${mode}`;

  const defs = `
    <pattern id="${gridId}" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1" fill="${p.grid}" />
    </pattern>
    <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${p.avatarGradStart}" />
      <stop offset="100%" stop-color="${p.avatarGradEnd}" />
    </linearGradient>
    <linearGradient id="${accentGradId}" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${p.accent}" />
      <stop offset="50%" stop-color="${p.accentAlt}" />
      <stop offset="100%" stop-color="${p.success}" />
    </linearGradient>
    <radialGradient id="${glowId}" cx="88%" cy="50%" r="48%">
      <stop offset="0%" stop-color="${p.accent}" stop-opacity="${mode === "dark" ? "0.18" : "0.10"}" />
      <stop offset="100%" stop-color="${p.accent}" stop-opacity="0" />
    </radialGradient>
    <clipPath id="${clipId}">
      <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR}" />
    </clipPath>
    <clipPath id="header-card-clip-${mode}">
      <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" />
    </clipPath>
  `;

  const statusText = config.status || "Open to Collaborate";
  const statusPillW = Math.ceil(statusText.length * 6.8 + 42);

  const chipLabels = ["Web Security", "Full-Stack Dev", "Kali & Linux"];
  let chipX = 36;
  const chipsMarkup = chipLabels
    .map((label) => {
      const cw = estimatePillWidth(label, 11.5, 22);
      const markup = `
        <rect x="${chipX}" y="148" width="${cw}" height="26" rx="13" fill="${p.bg}" stroke="${p.border}" stroke-width="1"/>
        <text x="${chipX + cw / 2}" y="165" text-anchor="middle" font-family="${font}" font-size="11.5" font-weight="500" fill="${p.textSecondary}">${escapeXml(label)}</text>
      `;
      chipX += cw + 10;
      return markup;
    })
    .join("");

  const avatarMarkup = avatar
    ? `
      <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR + 4}" fill="none" stroke="url(#${gradId})" stroke-width="2.5" />
      <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR}" fill="${p.bg}" />
      <image href="${avatar.dataUri}" x="${avatarCx - avatarR}" y="${avatarCy - avatarR}" width="${avatarR * 2}" height="${avatarR * 2}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})" />
    `
    : `
      <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR + 4}" fill="none" stroke="url(#${gradId})" stroke-width="2.5" />
      <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR}" fill="url(#${gradId})" opacity="${mode === "dark" ? "0.22" : "0.14"}" />
      <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR - 2}" fill="none" stroke="${p.border}" stroke-width="1" stroke-dasharray="4 4" />
      <text x="${avatarCx}" y="${avatarCy + 14}" text-anchor="middle" font-family="${font}" font-size="42" font-weight="700" letter-spacing="2" fill="${p.text}">${escapeXml(config.initials || "MY")}</text>
      <text x="${avatarCx}" y="${avatarCy + 34}" text-anchor="middle" font-family="${mono}" font-size="10.5" fill="${p.textSecondary}">@${escapeXml(config.username)}</text>
    `;

  const body = `
    <g clip-path="url(#header-card-clip-${mode})">
      <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${p.surface}" />
      <rect x="1" y="1" width="${w - 2}" height="${h - 2}" fill="url(#${gridId})" opacity="${mode === "dark" ? "0.75" : "0.85"}" />
      <rect x="1" y="1" width="${w - 2}" height="${h - 2}" fill="url(#${glowId})" />
      <rect x="0" y="0" width="${w}" height="4" fill="url(#${accentGradId})" />
    </g>
    <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="none" stroke="${p.border}" stroke-width="1" />

    <!-- Status badge -->
    <rect x="36" y="30" width="${statusPillW}" height="24" rx="12" fill="${p.successSoft}" stroke="${p.success}" stroke-opacity="0.4" stroke-width="1" />
    <circle cx="49" cy="42" r="3.5" fill="${p.success}" />
    <text x="59" y="46" font-family="${mono}" font-size="11" font-weight="600" fill="${p.success}">${escapeXml(statusText)}</text>

    <!-- Handle -->
    <text x="${36 + statusPillW + 14}" y="46" font-family="${mono}" font-size="12" fill="${p.textMuted}">@${escapeXml(config.username)}</text>

    <!-- Hero Name -->
    <text x="36" y="96" font-family="${font}" font-size="38" font-weight="700" letter-spacing="-0.6" fill="${p.text}">${escapeXml(config.name)}</text>

    <!-- Role / Tagline -->
    <text x="36" y="128" font-family="${font}" font-size="15.5" font-weight="500" fill="${p.textSecondary}">${escapeXml(config.role)}</text>

    <!-- Focus chips -->
    ${chipsMarkup}

    <!-- Circular avatar or stylized MY monogram fallback -->
    ${avatarMarkup}
  `;

  return svgShell(w, h, `${config.name} — ${config.role}`, mode, defs, body);
}

// 2. About Card (880 x ~156)
function renderAbout(config, mode) {
  const w = 880;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;

  const lines = wrapText(config.about, 96, 3);
  const focus = config.focusAreas || [];
  const bioStartY = 66;
  const lineH = 22;
  const pillY = bioStartY + lines.length * lineH + 10;
  const h = pillY + 26 + 22;

  let fx = 28;
  const focusMarkup = focus
    .map((item) => {
      const pw = estimatePillWidth(item, 11.5, 28);
      const markup = `
        <rect x="${fx}" y="${pillY}" width="${pw}" height="26" rx="13" fill="${p.bg}" stroke="${p.border}" stroke-width="1"/>
        <circle cx="${fx + 12}" cy="${pillY + 13}" r="2.8" fill="${p.accentAlt}"/>
        <text x="${fx + 21}" y="${pillY + 17}" font-family="${font}" font-size="11.5" font-weight="500" fill="${p.text}">${escapeXml(item)}</text>
      `;
      fx += pw + 10;
      return markup;
    })
    .join("");

  const textMarkup = lines
    .map(
      (line, idx) =>
        `<text x="28" y="${bioStartY + idx * lineH}" font-family="${font}" font-size="14" fill="${p.textSecondary}">${escapeXml(line)}</text>`
    )
    .join("");

  const body = `
    ${cardSurface(w, h, p)}
    <rect x="0.5" y="0.5" width="${w - 1}" height="38" rx="12" fill="${p.surfaceAlt}" stroke="${p.border}" stroke-width="1"/>
    <rect x="1" y="26" width="${w - 2}" height="13" fill="${p.surfaceAlt}"/>
    <line x1="1" y1="38.5" x2="${w - 1}" y2="38.5" stroke="${p.borderSubtle}" stroke-width="1"/>
    ${icon("terminal", 18, 12, 14, p.accent)}
    <text x="39" y="23.5" font-family="${mono}" font-size="12" font-weight="600" fill="${p.text}">about.md</text>
    <text x="${w - 22}" y="23.5" text-anchor="end" font-family="${mono}" font-size="11" fill="${p.textMuted}">$ whoami</text>
    ${textMarkup}
    ${focusMarkup}
  `;

  return svgShell(w, h, `About ${config.name}`, mode, "", body);
}

// 3. Stats Card (432 x 216)
function renderStats(config, data, mode) {
  const w = 432;
  const h = 216;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;
  const s = data.stats || {};

  const metrics = [
    { label: "Total Stars", value: fmtNum(s.stars), icon: "star", color: p.warning },
    { label: "Commits", value: fmtNum(s.commits), icon: "commit", color: p.accent },
    { label: "Pull Requests", value: fmtNum(s.pullRequests), icon: "pr", color: p.purple },
    { label: "Issues", value: fmtNum(s.issues), icon: "issue", color: p.success },
    { label: "Repositories", value: fmtNum(s.repos), icon: "repo", color: p.accentAlt },
    { label: "Followers", value: fmtNum(s.followers), icon: "users", color: p.accent },
  ];

  const colW = 190;
  const rowH = 50;
  const startX = 20;
  const startY = 48;
  const gapX = 12;
  const gapY = 8;

  const tiles = metrics
    .map((m, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = startX + col * (colW + gapX);
      const y = startY + row * (rowH + gapY);
      return `
        <rect x="${x}" y="${y}" width="${colW}" height="${rowH}" rx="8" fill="${p.bg}" stroke="${p.borderSubtle}" stroke-width="1"/>
        ${icon(m.icon, x + 12, y + 17, 16, m.color)}
        <text x="${x + 36}" y="${y + 22}" font-family="${font}" font-size="11" font-weight="500" fill="${p.textSecondary}">${escapeXml(m.label)}</text>
        <text x="${x + 36}" y="${y + 40}" font-family="${mono}" font-size="16" font-weight="700" fill="${p.text}">${escapeXml(m.value)}</text>
      `;
    })
    .join("");

  const body = `
    ${cardSurface(w, h, p)}
    ${icon("shield", 20, 17, 15, p.accent)}
    <text x="41" y="29" font-family="${font}" font-size="13.5" font-weight="700" fill="${p.text}">GitHub Stats</text>
    <text x="${w - 20}" y="29" text-anchor="end" font-family="${mono}" font-size="10.5" fill="${p.textMuted}">${data.isFallback ? "sample" : "live"}</text>
    ${tiles}
  `;

  return svgShell(w, h, `${config.name} — GitHub Stats`, mode, "", body);
}

// 4. Languages Card (432 x 216)
function renderLanguages(config, data, mode) {
  const w = 432;
  const h = 216;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;

  const rawLangs = Array.isArray(data.languages) && data.languages.length
    ? data.languages
    : [{ name: "JavaScript", size: 1, color: "#f1e05a", percent: 100 }];

  const top = rawLangs.slice(0, 5);
  const rest = rawLangs.slice(5);
  if (rest.length === 1) {
    top.push(rest[0]);
  } else if (rest.length > 1) {
    const otherSize = rest.reduce((sum, l) => sum + Number(l.size || 0), 0);
    top.push({ name: "Other", size: otherSize, color: p.textMuted, percent: 0 });
  }

  const totalSize = top.reduce((sum, l) => sum + Math.max(Number(l.size || 0), Number(l.percent || 0), 0), 0) || 1;
  const langs = top.map((l) => {
    const basis = l.size ? Number(l.size) : Number(l.percent || 0);
    return {
      name: l.name,
      color: l.color || p.accent,
      percent: Number(((basis / totalSize) * 100).toFixed(1)),
    };
  });

  const barX = 20;
  const barY = 58;
  const barW = w - 40;
  const barH = 14;
  const clipId = `lang-bar-clip-${mode}`;

  let segX = barX;
  const barSegments = langs
    .map((l, idx) => {
      const segW = idx === langs.length - 1 ? Math.max(0, barX + barW - segX) : (l.percent / 100) * barW;
      const rect = `<rect x="${segX.toFixed(2)}" y="${barY}" width="${Math.max(segW, 1).toFixed(2)}" height="${barH}" fill="${escapeXml(l.color)}"/>`;
      segX += segW;
      return rect;
    })
    .join("");

  const legendStartY = 98;
  const colW = 196;
  const legendItems = langs
    .map((l, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const lx = 20 + col * colW;
      const ly = legendStartY + row * 34;
      return `
        <rect x="${lx}" y="${ly - 12}" width="${colW - 10}" height="28" rx="6" fill="${p.bg}" stroke="${p.borderSubtle}" stroke-width="1"/>
        <circle cx="${lx + 14}" cy="${ly + 2}" r="4.5" fill="${escapeXml(l.color)}"/>
        <text x="${lx + 26}" y="${ly + 6}" font-family="${font}" font-size="12" font-weight="500" fill="${p.text}">${escapeXml(l.name)}</text>
        <text x="${lx + colW - 20}" y="${ly + 6}" text-anchor="end" font-family="${mono}" font-size="11.5" font-weight="600" fill="${p.textSecondary}">${l.percent.toFixed(1)}%</text>
      `;
    })
    .join("");

  const defs = `<clipPath id="${clipId}"><rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="7"/></clipPath>`;

  const body = `
    ${cardSurface(w, h, p)}
    <circle cx="26" cy="24.5" r="5" fill="${p.accentAlt}"/>
    <text x="39" y="29" font-family="${font}" font-size="13.5" font-weight="700" fill="${p.text}">Top Languages</text>
    <text x="${w - 20}" y="29" text-anchor="end" font-family="${mono}" font-size="10.5" fill="${p.textMuted}">by code bytes</text>
    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="7" fill="${p.bg}"/>
    <g clip-path="url(#${clipId})">${barSegments}</g>
    ${legendItems}
  `;

  return svgShell(w, h, `${config.name} — Top Languages`, mode, defs, body);
}

// 5. Streak Card (880 x 196)
function renderStreak(config, data, mode) {
  const w = 880;
  const h = 196;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;
  const st = data.streaks || computeStreaks(data.calendar);

  // Top 3 stat columns inside y=18..118
  const dividers = `
    <line x1="293" y1="26" x2="293" y2="112" stroke="${p.borderSubtle}" stroke-width="1"/>
    <line x1="587" y1="26" x2="587" y2="112" stroke="${p.borderSubtle}" stroke-width="1"/>
  `;

  const streakCols = `
    <!-- Current Streak -->
    <g transform="translate(146, 0)">
      <circle cx="0" cy="48" r="24" fill="${p.accentSoft}" stroke="${p.accent}" stroke-width="2"/>
      ${icon("flame", -8, 40, 16, p.accent)}
      <text x="0" y="92" text-anchor="middle" font-family="${mono}" font-size="24" font-weight="700" fill="${p.text}">${fmtNum(st.current)} <tspan font-size="13" font-weight="500" fill="${p.textSecondary}">days</tspan></text>
      <text x="0" y="110" text-anchor="middle" font-family="${font}" font-size="11.5" font-weight="600" fill="${p.accent}">Current Streak</text>
      <text x="0" y="125" text-anchor="middle" font-family="${mono}" font-size="10" fill="${p.textMuted}">${escapeXml(st.currentRange || "—")}</text>
    </g>

    <!-- Total Contributions -->
    <g transform="translate(440, 0)">
      <text x="0" y="34" text-anchor="middle" font-family="${font}" font-size="12" font-weight="600" fill="${p.textSecondary}">Total Contributions</text>
      <text x="0" y="76" text-anchor="middle" font-family="${mono}" font-size="40" font-weight="700" fill="${p.text}">${fmtNum(st.totalContributions)}</text>
      <text x="0" y="98" text-anchor="middle" font-family="${mono}" font-size="10.5" fill="${p.textMuted}">${escapeXml(st.calendarRange || "Last 12 months")}</text>
      <rect x="-56" y="108" width="112" height="20" rx="10" fill="${p.successSoft}" stroke="${p.success}" stroke-opacity="0.35" stroke-width="1"/>
      <text x="0" y="122" text-anchor="middle" font-family="${mono}" font-size="10" font-weight="600" fill="${p.success}">${fmtNum(st.activeDays)} active days</text>
    </g>

    <!-- Longest Streak -->
    <g transform="translate(734, 0)">
      <circle cx="0" cy="48" r="24" fill="${p.successSoft}" stroke="${p.success}" stroke-width="2"/>
      ${icon("trophy", -8, 40, 16, p.success)}
      <text x="0" y="92" text-anchor="middle" font-family="${mono}" font-size="24" font-weight="700" fill="${p.text}">${fmtNum(st.longest)} <tspan font-size="13" font-weight="500" fill="${p.textSecondary}">days</tspan></text>
      <text x="0" y="110" text-anchor="middle" font-family="${font}" font-size="11.5" font-weight="600" fill="${p.success}">Longest Streak</text>
      <text x="0" y="125" text-anchor="middle" font-family="${mono}" font-size="10" fill="${p.textMuted}">${escapeXml(st.longestRange || "—")}</text>
    </g>
  `;

  // Bottom mini 52-week contribution bar strip
  const weeks = (data.calendar?.weeks || []).slice(-52);
  const stripX = 28;
  const stripY = 148;
  const stripW = w - 56;
  const weekStep = weeks.length > 0 ? stripW / weeks.length : 15.8;
  const cellW = Math.max(weekStep - 3.5, 4);

  const heatColor = (total) => {
    if (total === 0) return p.heat[0];
    if (total <= 3) return p.heat[1];
    if (total <= 7) return p.heat[2];
    if (total <= 14) return p.heat[3];
    return p.heat[4];
  };

  const bars = weeks
    .map((wk, idx) => {
      const total = (wk.contributionDays || []).reduce((sum, d) => sum + Number(d.contributionCount || 0), 0);
      const x = stripX + idx * weekStep;
      const barHeight = total === 0 ? 5 : Math.min(26, 6 + Math.round(total * 1.3));
      const y = stripY + (26 - barHeight);
      return `<rect x="${x.toFixed(1)}" y="${y}" width="${cellW.toFixed(1)}" height="${barHeight}" rx="2.5" fill="${heatColor(total)}"/>`;
    })
    .join("");

  const body = `
    ${cardSurface(w, h, p)}
    ${dividers}
    ${streakCols}
    <line x1="28" y1="138" x2="${w - 28}" y2="138" stroke="${p.borderSubtle}" stroke-width="1"/>
    ${bars}
  `;

  return svgShell(w, h, `${config.name} — Contribution Streak`, mode, "", body);
}

// 6. Stack Card (880 x dynamic)
function renderStack(config, mode) {
  const w = 880;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;
  const categories = config.stack || [];

  const labelX = 28;
  const pillStartX = 200;
  const pillMaxX = w - 28;
  const pillH = 26;
  const pillGapX = 8;
  const pillGapY = 8;

  let cursorY = 54;
  const rowsMarkup = categories
    .map((cat, idx) => {
      const accentColor = p[cat.accentKey] || p.accent;
      let px = pillStartX;
      let py = cursorY;
      const pills = [];

      for (const item of cat.items || []) {
        const pw = estimatePillWidth(item, 11.5, 22);
        if (px + pw > pillMaxX && px > pillStartX) {
          px = pillStartX;
          py += pillH + pillGapY;
        }
        pills.push(`
          <rect x="${px}" y="${py}" width="${pw}" height="${pillH}" rx="6" fill="${p.bg}" stroke="${p.border}" stroke-width="1"/>
          <text x="${px + pw / 2}" y="${py + 17}" text-anchor="middle" font-family="${font}" font-size="11.5" font-weight="500" fill="${p.text}">${escapeXml(item)}</text>
        `);
        px += pw + pillGapX;
      }

      const rowBottom = py + pillH;
      const divider =
        idx < categories.length - 1
          ? `<line x1="28" y1="${rowBottom + 13}" x2="${w - 28}" y2="${rowBottom + 13}" stroke="${p.borderSubtle}" stroke-width="1"/>`
          : "";

      const markup = `
        <circle cx="${labelX + 5}" cy="${cursorY + 13}" r="3.5" fill="${accentColor}"/>
        <text x="${labelX + 18}" y="${cursorY + 17}" font-family="${font}" font-size="12.5" font-weight="600" fill="${p.text}">${escapeXml(cat.category)}</text>
        ${pills.join("")}
        ${divider}
      `;
      cursorY = rowBottom + 26;
      return markup;
    })
    .join("");

  const h = cursorY + 2;

  const body = `
    ${cardSurface(w, h, p)}
    <text x="28" y="30" font-family="${font}" font-size="13.5" font-weight="700" fill="${p.text}">Tech Stack</text>
    <text x="${w - 28}" y="30" text-anchor="end" font-family="${mono}" font-size="10.5" fill="${p.textMuted}">languages · security · tools</text>
    <line x1="28" y1="42" x2="${w - 28}" y2="42" stroke="${p.borderSubtle}" stroke-width="1"/>
    ${rowsMarkup}
  `;

  return svgShell(w, h, `${config.name} — Tech Stack`, mode, "", body);
}

// 7. Projects Heading Card (880 x 52)
function renderProjectsHeading(config, mode) {
  const w = 880;
  const h = 52;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;
  const count = (config.projects || []).length;

  const body = `
    <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="10" fill="${p.surface}" stroke="${p.border}" stroke-width="1"/>
    <rect x="16" y="15" width="4" height="22" rx="2" fill="${p.accent}"/>
    <text x="30" y="31" font-family="${font}" font-size="14" font-weight="700" letter-spacing="0.8" fill="${p.text}">FEATURED PROJECTS</text>
    <text x="${w - 20}" y="30" text-anchor="end" font-family="${mono}" font-size="11" fill="${p.textMuted}">${count} selected builds</text>
  `;

  return svgShell(w, h, `${config.name} — Featured Projects`, mode, "", body);
}

// 8. Project Card (432 x 162)
function renderProject(config, project, mode) {
  const w = 432;
  const h = 162;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;

  const lines = wrapText(project.description, 52, 2);
  const descMarkup = lines
    .map(
      (line, idx) =>
        `<text x="20" y="${74 + idx * 19}" font-family="${font}" font-size="12.5" fill="${p.textSecondary}">${escapeXml(line)}</text>`
    )
    .join("");

  let tx = 20;
  const tagMarkup = (project.tags || [])
    .slice(0, 3)
    .map((tag) => {
      const tw = estimatePillWidth(tag, 10.5, 18);
      const markup = `
        <rect x="${tx}" y="120" width="${tw}" height="22" rx="11" fill="${p.bg}" stroke="${p.borderSubtle}" stroke-width="1"/>
        <text x="${tx + tw / 2}" y="135" text-anchor="middle" font-family="${mono}" font-size="10.5" fill="${p.textSecondary}">${escapeXml(tag)}</text>
      `;
      tx += tw + 8;
      return markup;
    })
    .join("");

  const badge = project.badge || "";
  const badgeW = badge ? estimatePillWidth(badge, 10, 16) : 0;
  const badgeMarkup = badge
    ? `
      <rect x="${w - 44 - badgeW}" y="20" width="${badgeW}" height="20" rx="10" fill="${p.accentSoft}" stroke="${p.accentBorder}" stroke-width="1"/>
      <text x="${w - 44 - badgeW / 2}" y="34" text-anchor="middle" font-family="${mono}" font-size="10" font-weight="600" fill="${p.accent}">${escapeXml(badge)}</text>
    `
    : "";

  const body = `
    ${cardSurface(w, h, p)}
    <rect x="0" y="0" width="4" height="${h}" rx="2" fill="${escapeXml(project.languageColor || p.accent)}" opacity="0.85"/>
    ${icon("folder", 20, 22, 16, p.accent)}
    <text x="44" y="35" font-family="${font}" font-size="15.5" font-weight="700" fill="${p.text}">${escapeXml(project.name)}</text>
    ${badgeMarkup}
    ${icon("arrowUpRight", w - 34, 22, 15, p.textMuted)}
    ${descMarkup}
    <line x1="20" y1="108" x2="${w - 20}" y2="108" stroke="${p.borderSubtle}" stroke-width="1"/>
    ${tagMarkup}
    <circle cx="${w - 28 - (project.language ? estimatePillWidth(project.language, 11, 0) : 0) - 8}" cy="131" r="4" fill="${escapeXml(project.languageColor || p.accent)}"/>
    <text x="${w - 20}" y="135" text-anchor="end" font-family="${font}" font-size="11" font-weight="500" fill="${p.textSecondary}">${escapeXml(project.language || "")}</text>
  `;

  return svgShell(w, h, `${project.name}: ${project.description}`, mode, "", body);
}

// 9. Link Card (210 x 82)
function renderLink(config, link, mode) {
  const w = 210;
  const h = 82;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;
  const handle = link.handle || "";
  const displayHandle = handle.length > 21 ? `${handle.slice(0, 20)}…` : handle;

  const body = `
    ${cardSurface(w, h, p, { rx: 10 })}
    <rect x="14" y="21" width="40" height="40" rx="10" fill="${p.bg}" stroke="${p.borderSubtle}" stroke-width="1"/>
    ${icon(link.icon || "globe", 25, 32, 18, p.accent)}
    <text x="64" y="37" font-family="${font}" font-size="13.5" font-weight="700" fill="${p.text}">${escapeXml(link.label)}</text>
    <text x="64" y="55" font-family="${mono}" font-size="10.2" fill="${p.textSecondary}">${escapeXml(displayHandle)}</text>
    ${icon("arrowUpRight", w - 26, 13, 13, p.textMuted)}
  `;

  return svgShell(w, h, `${link.label}: ${handle}`, mode, "", body);
}

// 10. Footer Card (880 x 56)
function renderFooter(config, data, mode) {
  const w = 880;
  const h = 56;
  const p = config.theme[mode];
  const font = config.theme.fontFamily;
  const mono = config.theme.monoFamily;
  const updated = formatUpdatedTimestamp(data.fetchedAt);
  const suffix = data.isFallback ? " (sample stats)" : "";

  const body = `
    ${cardSurface(w, h, p, { rx: 10 })}
    <circle cx="26" cy="28" r="3.5" fill="${p.success}"/>
    <text x="38" y="32" font-family="${mono}" font-size="11.5" font-weight="600" fill="${p.text}">${escapeXml(config.name)}<tspan font-weight="400" font-size="11" fill="${p.textMuted}">  ·  @${escapeXml(config.username)}  ·  dual-theme SVG profile</tspan></text>
    <text x="${w - 24}" y="32" text-anchor="end" font-family="${mono}" font-size="11" fill="${p.textSecondary}">Updated ${escapeXml(updated + suffix)}</text>
  `;

  return svgShell(w, h, `${config.name} — Footer (Updated ${updated})`, mode, "", body);
}

async function writePair(name, renderFn) {
  for (const mode of ["dark", "light"]) {
    const filePath = path.join(CARDS_DIR, `${name}-${mode}.svg`);
    await writeFile(filePath, renderFn(mode), "utf8");
  }
}

async function main() {
  const config = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  const data = await loadStatsData(config);
  const avatar = await loadAvatarDataUri(config.avatarBasename || config.username);

  if (avatar) {
    console.log(`Embedding circular avatar from ${avatar.filename} (Base64 data URI).`);
  } else {
    console.log(
      `No root avatar image found for '${config.avatarBasename || config.username}.{jpeg,jpg,png}'; rendering stylized '${config.initials || "MY"}' monogram fallback.`
    );
  }

  await mkdir(CARDS_DIR, { recursive: true });

  await writePair("header", (mode) => renderHeader(config, avatar, mode));
  await writePair("about", (mode) => renderAbout(config, mode));
  await writePair("stats", (mode) => renderStats(config, data, mode));
  await writePair("streak", (mode) => renderStreak(config, data, mode));
  await writePair("languages", (mode) => renderLanguages(config, data, mode));
  await writePair("stack", (mode) => renderStack(config, mode));
  await writePair("projects-heading", (mode) => renderProjectsHeading(config, mode));

  const projects = (config.projects || []).slice(0, 4);
  for (let i = 0; i < projects.length; i++) {
    await writePair(`project-${i + 1}`, (mode) => renderProject(config, projects[i], mode));
  }

  const links = (config.links || []).slice(0, 4);
  for (let i = 0; i < links.length; i++) {
    await writePair(`link-${i + 1}`, (mode) => renderLink(config, links[i], mode));
  }

  await writePair("footer", (mode) => renderFooter(config, data, mode));

  const totalFiles = (7 + projects.length + links.length + 1) * 2;
  console.log(`Rendered ${totalFiles} dual-theme SVG cards into profile/cards/.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
