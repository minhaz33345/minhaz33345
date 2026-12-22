import { mkdir, readFile, writeFile } from 'node:fs/promises';

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('GITHUB_TOKEN is not set, nothing fetched. render.mjs will use saved or sample data.');
  process.exit(0);
}

const { username: login } = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8'));
const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];

async function graphql(query, variables = {}) {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${token}`, 'User-Agent': 'profile-cards' },
    body: JSON.stringify({ query, variables: { login, ...variables } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub GraphQL ${response.status}: ${await response.text()}`);
  const { data, errors } = await response.json();
  if (errors?.length) throw new Error(errors.map((e) => e.message).join('; '));
  if (!data.user) throw new Error(`No GitHub user called ${login}`);
  return data.user;
}

const user = await graphql(`query($login: String!) { user(login: $login) {
  followers { totalCount }
  pullRequests { totalCount }
  issues { totalCount }
  contributionsCollection {
    contributionYears
    contributionCalendar { totalContributions weeks { contributionDays { date contributionCount contributionLevel } } }
  }
} }`);

const perYear = user.contributionsCollection.contributionYears.map(
  (y) => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") { totalCommitContributions }`,
);
const years = perYear.length
  ? await graphql(`query($login: String!) { user(login: $login) { ${perYear.join(' ')} } }`)
  : {};

let cursor = null;
let repoCount = 0;
let stars = 0;
const languages = new Map();
do {
  const { repositories } = await graphql(
    `query($login: String!, $cursor: String) { user(login: $login) {
      repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, privacy: PUBLIC) {
        totalCount
        pageInfo { hasNextPage endCursor }
        nodes { isFork stargazerCount languages(first: 30) { edges { size node { name color } } } }
      }
    } }`,
    { cursor },
  );
  repoCount = repositories.totalCount;
  for (const repo of repositories.nodes) {
    stars += repo.stargazerCount;
    if (repo.isFork) continue;
    for (const { size, node } of repo.languages.edges) {
      const entry = languages.get(node.name) ?? { name: node.name, color: node.color, size: 0 };
      entry.size += size;
      languages.set(node.name, entry);
    }
  }
  cursor = repositories.pageInfo.hasNextPage ? repositories.pageInfo.endCursor : null;
} while (cursor);

const calendar = user.contributionsCollection.contributionCalendar;
const data = {
  stats: {
    commits: Object.values(years).reduce((sum, year) => sum + year.totalCommitContributions, 0),
    pullRequests: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars,
    repos: repoCount,
    followers: user.followers.totalCount,
  },
  languages: [...languages.values()].sort((a, b) => b.size - a.size),
  calendar: {
    total: calendar.totalContributions,
    days: calendar.weeks.flatMap((week) => week.contributionDays).map((day) => ({
      date: day.date,
      count: day.contributionCount,
      level: LEVELS.indexOf(day.contributionLevel),
    })),
  },
};

await mkdir(new URL('./data/', import.meta.url), { recursive: true });
await writeFile(new URL('./data/github.json', import.meta.url), JSON.stringify(data, null, 2));
console.log(`Saved ${data.calendar.days.length} days, ${data.stats.repos} repos, ${data.languages.length} languages.`);
