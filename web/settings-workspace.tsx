import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { UserRecord } from "../src/auth.ts";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import type { Member, Workspace } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, Group, Item, SaveForm } from "./settings-part.tsx";
import type { Answered } from "./question.ts";
import { SharingChoice } from "./sharing.tsx";
import type { Sharing } from "../src/sharing.ts";
import { SHARING_CHOICES } from "./workspace.ts";

const ID = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const ONLY_OWNER = "Only the member who started it.";
const EMAIL = /^[^\s@,]+@[^\s@,]+$/;

/** The people of this deployment and how their new agents are shared. Admins change both. */
export function Members({ workspace: read }: { workspace: Answered<Workspace> }) {
  const { value: workspace } = read;
  const isAdmin = workspace?.me.role === "admin";
  return (
    <>
      <Notice problem={read.problem} />
      {workspace !== undefined && (
        <>
          <Group label="Members">
            {workspace.members.map((member) => (
              <Item
                key={member.owner}
                name={
                  member.owner === workspace.me.owner
                    ? `${member.displayName} (you)`
                    : member.displayName
                }
                detail={isAdmin ? (member.email ?? "No email on file") : undefined}
                value={
                  !isAdmin
                    ? undefined
                    : member.disabled
                      ? "Disabled"
                      : member.role === "admin"
                        ? "Admin"
                        : undefined
                }
              >
                {isAdmin
                  ? (close) => (
                      <MemberForm
                        member={member}
                        isMe={member.owner === workspace.me.owner}
                        onSaved={close}
                      />
                    )
                  : undefined}
              </Item>
            ))}
            {isAdmin && (
              <Item name="Add member" isAdd>
                {(close) => (
                  <MemberForm
                    taken={new Set(workspace.members.map(({ owner }) => owner))}
                    onSaved={close}
                  />
                )}
              </Item>
            )}
          </Group>
          <NewAgents workspace={workspace} isAdmin={isAdmin} />
        </>
      )}
    </>
  );
}

function keepMember({ owner, displayName, role, email, disabledAt }: UserRecord): void {
  if (answers.person.known().value?.owner === owner) {
    answers.person.change(() => ({ owner, displayName, role }));
  }
  answers.workspace.change((workspace) => {
    const me = workspace.me.owner === owner ? { ...workspace.me, role } : workspace.me;
    const at = workspace.members.findIndex((one) => one.owner === owner);
    const member: Member = {
      owner,
      displayName,
      role,
      email: email ?? null,
      disabled: disabledAt !== undefined,
      primary: workspace.members[at]?.primary === true,
    };
    const members = at === -1 ? [...workspace.members, member] : workspace.members.with(at, member);
    return {
      ...workspace,
      me,
      members:
        me.role === "admin"
          ? members
          : members
              .filter((one) => !one.disabled)
              .map((one) => ({ owner: one.owner, displayName: one.displayName })),
    };
  });
  void answers.workspace.refresh();
}

/** Lets a member out, or in again. */
function Access({ member, isMe }: { member: Member; isMe: boolean }) {
  if (member.primary || isMe) {
    return null;
  }
  if (member.disabled) {
    return (
      <Act
        label="Enable"
        run={async () => {
          keepMember(await api.setMember({ owner: member.owner }));
        }}
      />
    );
  }
  return (
    <Act
      label="Disable"
      isRisky
      run={async () => {
        keepMember(await api.disableMember(member.owner));
      }}
    />
  );
}

/** Who can open the agents that members start from now on. */
function NewAgents({ workspace, isAdmin }: { workspace: Workspace; isAdmin: boolean }) {
  const sharing = useAction();
  const [picked, pick] = useState<Sharing>();
  const usual = SHARING_CHOICES.find((choice) => choice.sharing === workspace.sharing);
  return (
    <Group title="Who can open new agents" note="Change it for one agent in its menu.">
      {isAdmin ? (
        <div className="item-body">
          <SharingChoice
            name="Who can open new agents"
            value={picked ?? workspace.sharing}
            disabled={sharing.pending}
            aboutPrivate={ONLY_OWNER}
            onChange={(next) => pick(next === workspace.sharing ? undefined : next)}
          />
          {(picked ?? workspace.sharing) === "prompt" && (
            <p className="warning">
              Everyone in the workspace can ask new agents to read their owner’s other agents and
              run commands with the owner’s sign-ins, connections and secrets, at the owner’s cost.
            </p>
          )}
          {picked !== undefined && picked !== workspace.sharing && (
            <div className="does">
              <Button
                disabled={sharing.pending}
                onClick={() =>
                  void sharing.run(async () => {
                    const saved = await api.setDefaultSharing(picked);
                    answers.workspace.change(() => saved);
                    pick(undefined);
                  })
                }
              >
                {sharing.pending ? "Saving…" : "Save"}
              </Button>
              <button
                type="button"
                className="plain"
                disabled={sharing.pending}
                onClick={() => pick(undefined)}
              >
                Cancel
              </button>
            </div>
          )}
          <Notice problem={sharing.problem} />
        </div>
      ) : (
        <Item
          name={usual?.label ?? workspace.sharing}
          detail={workspace.sharing === "private" ? ONLY_OWNER : usual?.about}
        />
      )}
    </Group>
  );
}

/** Adds a member, or changes `member`. */
function MemberForm({
  member,
  taken = new Set(),
  onSaved,
  isMe = false,
}: {
  member?: Member;
  taken?: ReadonlySet<string>;
  onSaved: () => void;
  isMe?: boolean;
}) {
  const [owner, setOwner] = useState(member?.owner ?? "");
  const [displayName, setDisplayName] = useState(member?.displayName ?? "");
  const [email, setEmail] = useState(member?.email ?? "");
  const [role, setRole] = useState<Workspace["me"]["role"]>(member?.role ?? "member");
  const id = owner.trim().toLowerCase();
  const why = !ID.test(id)
    ? "Up to 32 lower-case letters, digits, dots and hyphens."
    : taken.has(id)
      ? "There is a member with that ID."
      : email.trim() !== "" && !EMAIL.test(email.trim())
        ? "That isn’t an email address."
        : undefined;
  return (
    <SaveForm
      label={member === undefined ? "Add" : "Save"}
      isReady={why === undefined}
      save={async () => {
        const saved = await api.setMember({
          owner: id,
          displayName,
          email: email.trim(),
          role,
          keepDisabled: true,
        });
        keepMember(saved);
      }}
      onSaved={onSaved}
      beside={member !== undefined && <Access member={member} isMe={isMe} />}
    >
      {member === undefined && (
        <label>
          <span>ID, which can’t change later</span>
          <Input
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="ada"
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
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
        <span>Sign-in email</span>
        <Input
          type="email"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      {email.trim() !== (member?.email ?? "") && (
        <p className="quiet">Also add it to this page’s Access policy in Cloudflare.</p>
      )}
      {!member?.primary && (
        <label>
          <span>Role</span>
          <select
            value={role}
            onChange={(event) => setRole(event.target.value === "admin" ? "admin" : "member")}
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
        </label>
      )}
      {isMe && role === "member" && (
        <p className="warning" role="alert">
          You’ll lose admin access. Another admin can restore it.
        </p>
      )}
      {owner !== "" && why !== undefined && <p className="quiet">{why}</p>}
    </SaveForm>
  );
}
