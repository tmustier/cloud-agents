export const noIssueYet = (name: string): string =>
  `  No issue yet. If your change is not the cause: npm run failing -- '${name.replaceAll("'", String.raw`'\''`)}'`;
