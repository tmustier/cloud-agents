const REPOS = ["offline/shop", "offline/site", "offline/docs"];

/** GitHub as far as it says which repositories there are. */
export function answerGitHub(request: Request): Response {
  const { pathname } = new URL(request.url);
  if (pathname === "/user") {
    return Response.json({ login: "ada", id: 1, name: "Ada" });
  }
  const about = REPOS.map((full_name) => ({
    full_name,
    default_branch: "main",
    private: false,
    archived: false,
    permissions: { push: true },
  }));
  if (pathname === "/user/repos") {
    return Response.json(about);
  }
  if (pathname === "/repos/tmustier/cloud-agents") {
    return Response.json({ full_name: "tmustier/cloud-agents", default_branch: "main" });
  }
  const found = about.find(({ full_name }) => pathname.toLowerCase() === `/repos/${full_name}`);
  return found === undefined
    ? Response.json({ message: "Not Found" }, { status: 404 })
    : Response.json(found);
}
