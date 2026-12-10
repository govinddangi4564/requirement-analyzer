import { httpError } from "../utils/httpError.js";

export function getIntegrationStatus(env = process.env) {
  return {
    jira: Boolean(
      env.JIRA_BASE_URL && env.JIRA_EMAIL && env.JIRA_API_TOKEN && env.JIRA_PROJECT_KEY
    ),
    trello: Boolean(env.TRELLO_API_KEY && env.TRELLO_TOKEN && env.TRELLO_LIST_ID),
    notion: Boolean(env.NOTION_API_KEY && env.NOTION_DATABASE_ID),
    linear: Boolean(env.LINEAR_API_KEY && env.LINEAR_TEAM_ID),
  };
}

export function collectApprovedFeatures(result) {
  const requested = Array.isArray(result?.features?.requested) ? result.features.requested : [];
  const suggested = Array.isArray(result?.features?.suggested)
    ? result.features.suggested.filter((s) => s.decision === "accepted")
    : [];

  return [
    ...requested.map((f) => ({
      id: f.id || "",
      title: f.name,
      description: `${f.description || ""}\nPriority: ${f.priority}\nSource quote: "${f.sourceQuote || ""}"`.trim(),
      priority: f.priority,
    })),
    ...suggested.map((s) => ({
      id: s.id || "",
      title: `[AI Approved] ${s.name}`,
      description: `${s.description || ""}\nBusiness value: ${s.businessValue || ""}`.trim(),
      priority: "Should",
    })),
  ];
}

export async function pushToIntegration(
  provider,
  { project, features, env = process.env, fetchFn = fetch }
) {
  const status = getIntegrationStatus(env);
  if (!status[provider]) {
    throw httpError(400, `Integration '${provider}' is not configured in environment variables.`);
  }
  if (!features || features.length === 0) {
    throw httpError(400, "No features available to export.");
  }

  const exported = [];

  if (provider === "jira") {
    const auth = Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString("base64");
    const base = env.JIRA_BASE_URL.replace(/\/+$/, "");
    for (const f of features) {
      const res = await fetchFn(`${base}/rest/api/3/issue`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          fields: {
            project: { key: env.JIRA_PROJECT_KEY },
            summary: `[${project.name}] ${f.title}`.slice(0, 250),
            issuetype: { name: env.JIRA_ISSUE_TYPE || "Task" },
            description: {
              type: "doc",
              version: 1,
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: f.description || f.title }],
                },
              ],
            },
          },
        }),
      });
      if (!res.ok) throw httpError(502, `Jira API error (${res.status}).`);
      const data = await res.json();
      exported.push({ id: data.key || data.id, title: f.title });
    }
    return { provider, count: exported.length, items: exported };
  }

  if (provider === "trello") {
    for (const f of features) {
      const url = new URL("https://api.trello.com/1/cards");
      url.searchParams.set("key", env.TRELLO_API_KEY);
      url.searchParams.set("token", env.TRELLO_TOKEN);
      url.searchParams.set("idList", env.TRELLO_LIST_ID);
      url.searchParams.set("name", `[${project.name}] ${f.title}`);
      url.searchParams.set("desc", f.description || f.title);

      const res = await fetchFn(url.toString(), { method: "POST" });
      if (!res.ok) throw httpError(502, `Trello API error (${res.status}).`);
      const data = await res.json();
      exported.push({ id: data.id, url: data.shortUrl, title: f.title });
    }
    return { provider, count: exported.length, items: exported };
  }

  if (provider === "notion") {
    for (const f of features) {
      const res = await fetchFn("https://api.notion.com/v1/pages", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.NOTION_API_KEY}`,
          "Notion-Version": "2022-06-28",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          parent: { database_id: env.NOTION_DATABASE_ID },
          properties: {
            Name: { title: [{ text: { content: `[${project.name}] ${f.title}` } }] },
          },
        }),
      });
      if (!res.ok) throw httpError(502, `Notion API error (${res.status}).`);
      const data = await res.json();
      exported.push({ id: data.id, url: data.url, title: f.title });
    }
    return { provider, count: exported.length, items: exported };
  }

  if (provider === "linear") {
    for (const f of features) {
      const res = await fetchFn("https://api.linear.app/graphql", {
        method: "POST",
        headers: {
          Authorization: env.LINEAR_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: `mutation CreateIssue($teamId: String!, $title: String!, $description: String) {
            issueCreate(input: { teamId: $teamId, title: $title, description: $description }) {
              success
              issue { id identifier url }
            }
          }`,
          variables: {
            teamId: env.LINEAR_TEAM_ID,
            title: `[${project.name}] ${f.title}`,
            description: f.description || f.title,
          },
        }),
      });
      if (!res.ok) throw httpError(502, `Linear API error (${res.status}).`);
      const data = await res.json();
      const issue = data?.data?.issueCreate?.issue;
      if (!data?.data?.issueCreate?.success) {
        throw httpError(502, "Linear issue creation failed.");
      }
      exported.push({ id: issue?.identifier || issue?.id, url: issue?.url, title: f.title });
    }
    return { provider, count: exported.length, items: exported };
  }

  throw httpError(400, `Unsupported integration provider '${provider}'.`);
}
