import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import type { Sharing } from "../src/sharing.ts";
import { api } from "./api.ts";
import type { Member } from "./api.ts";
import { useAction, useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { RepositoryPicker } from "./repository-picker.tsx";
import { Act, Item, Part } from "./settings-part.tsx";
import { SharingChoice } from "./sharing.tsx";
import { keepWorkspace, PROMPT_WARNING, SHARING_CHOICES } from "./workspace.ts";

const ID = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const ONLY_OWNER = "Only the member who started it.";
const EMAIL = /^[^\s@,]+@[^\s@,]+$/;
/** What `open` holds while the form for a project shows; no member has this id. */
const PROJECT = "/project";

/** The people of this deployment and how their new agents are shared. Admins change both. */
export function WorkspacePart() {
  const { value: workspace, problem, refresh } = useRead(api.workspace);
  const [open, setOpen] = useState<string>();
  const sharing = useAction();
  useEffect(() => {
    if (workspace !== undefined) {
      keepWorkspace(workspace);
    }
  }, [workspace]);
  const isAdmin = workspace?.me.role === "admin";
  const usual = SHARING_CHOICES.find((choice) => choice.sharing === workspace?.sharing);
  return (
    <Part
      title="Workspace"
      about="The people who use these agents. Each has their own sign-ins, connections and secrets, and shares the agents they choose."
    >
      <Notice problem={problem} />
      {workspace === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {workspace?.members.map((member) => (
        <div key={member.owner} className="member">
          <Item
            name={
              member.owner === workspace.me.owner
                ? `${member.displayName} (you)`
                : member.displayName
            }
            state={stateOf(member)}
            acts={
              isAdmin && (
                <>
                  <button
                    type="button"
                    className="plain"
                    onClick={() => setOpen(open === member.owner ? undefined : member.owner)}
                  >
                    Change
                  </button>
                  {member.disabled ? (
                    <Act
                      label="Let in again"
                      run={async () => {
                        await api.setMember({ owner: member.owner });
                        await refresh();
                      }}
                    />
                  ) : (
                    member.owner !== workspace.me.owner && (
                      <Act
                        label="Disable"
                        isRisky
                        run={async () => {
                          await api.disableMember(member.owner);
                          await refresh();
                        }}
                      />
                    )
                  )}
                </>
              )
            }
          >
            {open === member.owner && (
              <MemberForm member={member} onSaved={refresh} onClose={() => setOpen(undefined)} />
            )}
          </Item>
        </div>
      ))}
      {isAdmin &&
        (open === "" ? (
          <MemberForm
            taken={new Set(workspace.members.map(({ owner }) => owner))}
            onSaved={refresh}
            onClose={() => setOpen(undefined)}
          />
        ) : (
          <button type="button" className="plain add" onClick={() => setOpen("")}>
            Add a member
          </button>
        ))}
      {workspace !== undefined && (
        <div className="sharing-default">
          <h3>New agents</h3>
          {isAdmin ? (
            <>
              <SharingChoice
                name="How new agents are shared"
                value={workspace.sharing}
                disabled={sharing.pending}
                aboutPrivate={ONLY_OWNER}
                onChange={(next) =>
                  void sharing.run(async () => {
                    keepWorkspace(await api.setDefaultSharing(next));
                    await refresh();
                  })
                }
              />
              {workspace.sharing === "prompt" && <p className="warning">{PROMPT_WARNING}</p>}
              <p className="quiet">
                Each member can share an agent differently from its menu. Agents that already exist
                stay as they are.
              </p>
              <Notice problem={sharing.problem} />
            </>
          ) : (
            <p className="quiet">
              {usual?.label}: {workspace.sharing === "private" ? ONLY_OWNER : usual?.about} You can
              share an agent differently from its menu.
            </p>
          )}
        </div>
      )}
      {workspace !== undefined && (
        <div className="sharing-default">
          <h3>A project’s agents</h3>
          <p className="quiet">
            Share every agent of yours in one project: those already there, and each new one as it
            starts. For that project this takes the place of the choice above.
          </p>
          {workspace.projects.map((project) => (
            <Item
              key={project.repo}
              name={project.repo}
              state={SHARING_CHOICES.find(({ sharing }) => sharing === project.sharing)?.label}
              acts={
                <Act
                  label="Follow the workspace again"
                  run={async () => {
                    await api.shareProject(project.repo, null);
                    await refresh();
                  }}
                />
              }
            />
          ))}
          {open === PROJECT ? (
            <ProjectForm
              me={workspace.me.owner}
              onSaved={refresh}
              onClose={() => setOpen(undefined)}
            />
          ) : (
            <button type="button" className="plain add" onClick={() => setOpen(PROJECT)}>
              Share a project
            </button>
          )}
        </div>
      )}
    </Part>
  );
}

/** Picks a repository and how its agents are shared. */
function ProjectForm({
  me,
  onSaved,
  onClose,
}: {
  /** Whose projects these are. */
  me: string;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [repo, setRepo] = useState<string | null>(null);
  const [sharing, setSharing] = useState<Sharing>("view");
  const [projects, setProjects] = useState<Array<string>>();
  useEffect(() => {
    // Those with agents first, the newest agent's first: they are the likely ones.
    Promise.all([api.agents(), api.repositories().catch(() => [])]).then(
      ([agents, repositories]) => {
        const used = agents
          .toSorted((a, b) => b.updatedAt - a.updatedAt)
          .flatMap(({ repo: used, owner }) => (used === undefined || owner !== me ? [] : [used]));
        setProjects([...new Set([...used, ...repositories.map((one) => one.repo)])]);
      },
      () => setProjects([]),
    );
  }, [me]);
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        if (repo === null) {
          return;
        }
        void action
          .run(async () => {
            await api.shareProject(repo, sharing);
            await onSaved();
          })
          .then((saved) => saved && onClose());
      }}
    >
      <RepositoryPicker
        repositories={projects}
        value={repo}
        onChange={setRepo}
        ask="Choose a project"
      />
      <SharingChoice
        name="How this project's agents are shared"
        value={sharing}
        onChange={setSharing}
        aboutPrivate="Only you, whatever the workspace’s choice is."
      />
      {sharing === "prompt" && <p className="warning">{PROMPT_WARNING}</p>}
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="submit" disabled={action.pending || repo === null}>
          Share the project
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function stateOf(member: Member): string {
  return [
    member.owner,
    member.role === "admin" ? "Admin" : "Member",
    member.disabled ? "Disabled" : (member.email ?? "No email, so no sign-in to this page"),
  ].join(" · ");
}

/** Adds a member, or changes `member`. */
function MemberForm({
  member,
  taken = new Set(),
  onSaved,
  onClose,
}: {
  member?: Member;
  taken?: ReadonlySet<string>;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [owner, setOwner] = useState(member?.owner ?? "");
  const [displayName, setDisplayName] = useState(member?.displayName ?? "");
  const [email, setEmail] = useState(member?.email ?? "");
  const [role, setRole] = useState<Member["role"]>(member?.role ?? "member");
  const id = owner.trim().toLowerCase();
  const why = !ID.test(id)
    ? "The id is up to 32 lower-case letters, digits, dots and hyphens."
    : taken.has(id)
      ? "There is a member with that id; change them instead."
      : email.trim() !== "" && !EMAIL.test(email.trim())
        ? "That is no email address."
        : undefined;
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action
          .run(async () => {
            await api.setMember({ owner: id, displayName, email: email.trim(), role });
            await onSaved();
          })
          .then((saved) => saved && onClose());
      }}
    >
      {member === undefined && (
        <label>
          <span>Id, such as ada. It cannot change later.</span>
          <Input
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
            autoFocus
          />
        </label>
      )}
      <label>
        <span>Name</span>
        <Input
          autoComplete="off"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
        />
      </label>
      <label>
        <span>Email they sign in with</span>
        <Input
          type="email"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      <p className="quiet">
        Cloudflare Access must admit this email too: add it to the Access policy of this page in
        Cloudflare.
      </p>
      <label>
        <span>Role</span>
        <select
          value={role}
          onChange={(event) => setRole(event.target.value === "admin" ? "admin" : "member")}
        >
          <option value="member">Member</option>
          <option value="admin">Admin: also manages members and the default</option>
        </select>
      </label>
      {owner !== "" && why !== undefined && <p className="quiet">{why}</p>}
      <Notice problem={action.problem} />
      <div className="acts">
        <Button type="submit" density="compact" disabled={action.pending || why !== undefined}>
          {member === undefined ? "Add" : "Save"}
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
