export interface Discussion {
  number: number;
  body: string;
  author: { login: string } | null;
  category: { name: string };
  closed: boolean;
  comments: { nodes: { isMinimized: boolean; deletedAt: string | null }[] };
}

export function publicIndex(
  discussions: Discussion[],
  origin: string,
  category: string,
) {
  return discussions
    .flatMap((d) => {
      if (
        d.closed ||
        d.category.name !== category ||
        !d.author ||
        !["giscus", "giscus[bot]"].includes(d.author.login) ||
        !d.comments.nodes.some((c) => !c.isMinimized && !c.deletedAt)
      )
        return [];

      // giscus appends the backlink before its automatic strict-match marker.
      const lines = d.body.trimEnd().split(/\r?\n/);
      const link = lines.findLast((line) =>
        line.startsWith(origin + "/posts/"),
      );
      if (!link) return [];
      const match =
        /^\/posts\/([a-z0-9-]+)\/\?quote=([A-Za-z0-9_-]{1,6000})$/.exec(
          link.slice(origin.length),
        );
      if (!match) return [];
      const [, post, token] = match;
      return [{ post, token, number: d.number }];
    })
    .sort((a, b) => a.number - b.number);
}
