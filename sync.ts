import { publicIndex, type Discussion } from "./index.ts";
import { readFile } from "node:fs/promises";

const repo = process.env.GITHUB_REPOSITORY!;
const [owner, name] = repo.split("/");
const { origins } = JSON.parse(
  await readFile(new URL("giscus.json", import.meta.url), "utf8"),
);
const category = process.env.CATEGORY || "Annotations";

async function github(path: string, method: string, body?: object) {
  const response = await fetch("https://api.github.com/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + process.env.GITHUB_TOKEN,
      "Content-Type": "application/json",
      Accept: "application/vnd.github+json",
    },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  const result = await response.json();
  if (result.errors?.length)
    throw new Error(
      "GitHub GraphQL failed. Check Discussions and workflow permissions.",
    );
  return result;
}

const categories = await github("graphql", "POST", {
  query: `query($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      hasDiscussionsEnabled
      discussionCategories(first: 100) { nodes { id name } }
    }
  }`,
  variables: { owner, name },
});
if (categories.data.repository.hasDiscussionsEnabled === false) {
  console.log("Discussions 尚未启用，保留现有索引。");
  process.exit(0);
}
const categoryId = categories.data.repository.discussionCategories.nodes.find(
  (node: { name: string }) => node.name === category,
)?.id;
if (!categoryId)
  throw new Error("Annotation category not found. Check the category name.");

const query = `
  query($owner: String!, $name: String!, $categoryId: ID!, $cursor: String) {
    repository(owner: $owner, name: $name) {
      discussions(categoryId: $categoryId, first: 50, after: $cursor, orderBy: {field: CREATED_AT, direction: ASC}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id number body closed author { login } category { name }
          comments(first: 100) {
            nodes { isMinimized deletedAt }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }
  }`;

type CommentPage = Discussion["comments"] & {
  pageInfo?: { hasNextPage: boolean; endCursor: string | null };
};
// Do not drop a thread just because its first 100 comments were moderated.
async function findVisibleComment(
  thread: Discussion & { id: string; comments: CommentPage },
) {
  let batch = thread.comments;
  while (
    !thread.closed &&
    !batch.nodes.some((c) => !c.isMinimized && !c.deletedAt) &&
    batch.pageInfo?.hasNextPage
  ) {
    const cursor = batch.pageInfo.endCursor;
    if (!cursor) throw Error("Missing comment cursor");
    const next = await github("graphql", "POST", {
      query: `query($id: ID!, $cursor: String!) {
        node(id: $id) {
          ... on Discussion {
            comments(first: 100, after: $cursor) {
              pageInfo { hasNextPage endCursor }
              nodes { isMinimized deletedAt }
            }
          }
        }
      }`,
      variables: { id: thread.id, cursor },
    });
    batch = next.data.node.comments;
  }
  return { ...thread, comments: batch };
}

const threads: Discussion[] = [];
let cursor: string | null = null;
do {
  const page = await github("graphql", "POST", {
    query,
    variables: { owner, name, categoryId, cursor },
  });
  const { nodes, pageInfo } = page.data.repository.discussions;
  for (const thread of nodes) threads.push(await findVisibleComment(thread));
  cursor = pageInfo.hasNextPage ? pageInfo.endCursor : null;
} while (cursor);

const records = publicIndex(threads, origins[0], category);
const path = `repos/${repo}/contents/annotations.json`;
const current = await github(path, "GET");
const content = JSON.stringify(records) + "\n";
if (Buffer.from(current.content, "base64").toString() !== content) {
  await github(path, "PUT", {
    message: "同步公开批注索引",
    sha: current.sha,
    content: Buffer.from(content).toString("base64"),
  });
}
console.log("已收录的公开批注讨论数", records.length);
