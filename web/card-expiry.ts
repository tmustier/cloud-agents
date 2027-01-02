export const withSlash = (typed: string): string =>
  typed.replace(/^(0\d|1[0-2]|[2-9])(\d+)$/, "$1/$2");
