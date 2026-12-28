import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { api } from "./api.ts";
import type { Member, Workspace } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, Group, Item, SaveForm, Unread } from "./settings-part.tsx";
import type { Read } from "./settings-part.tsx";
import { SharingChoice } from "./sharing.tsx";
import type { Sharing } from "../src/sharing.ts";
import { keepWorkspace, SHARING_CHOICES } from "./workspace.ts";

const ID = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const ONLY_OWNER = "Only the member who started it.";
const EMAIL = /^[^\s@,]+@[^\s@,]+$/;

/** The people of this deployment and how their new agents are shared. Admins change both. */
export function Members({ workspace: read }: { workspace: Read<Workspace> }) {
  const { value: workspace, refresh } = read;
  const isAdmin = workspace?.me.role === "admin";
  return (
    <>
      <Unread of={read} />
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
                detail={member.email ?? "No email on file"}
                value={member.disabled ? "Disabled" : member.role === "admin" ? "Admin" : undefined}
              >
                {isAdmin
                  ? (close) => (
                      <MemberForm
                        member={member}
                        refresh={refresh}
                        onSaved={close}
                        beside={
                          <Access
                            member={member}
                            isMe={member.owner === workspace.me.owner}
                            refresh={refresh}
                          />
                        }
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
                    refresh={refresh}
                    onSaved={close}
                  />
                )}
              </Item>
            )}
          </Group>
          <NewAgents workspace={workspace} isAdmin={isAdmin} refresh={refresh} />
        </>
      )}
    </>
  );
}

/** Lets a member out, or in again. */
function Access({
  member,
  isMe,
  refresh,
}: {
  member: Member;
  isMe: boolean;
  refresh: () => Promise<void>;
}) {
  if (member.disabled) {
    return (
      <Act
        label="Enable"
        run={async () => {
          await api.setMember({ owner: member.owner });
          await refresh();
        }}
      />
    );
  }
  return (
    !isMe && (
      <Act
        label="Disable"
        isRisky
        run={async () => {
          await api.disableMember(member.owner);
          await refresh();
        }}
      />
    )
  );
}

/** Who can open the agents that members start from now on. */
function NewAgents({
  workspace,
  isAdmin,
  refresh,
}: {
  workspace: Workspace;
  isAdmin: boolean;
  refresh: () => Promise<void>;
}) {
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
                    keepWorkspace(await api.setDefaultSharing(picked));
                    await refresh();
                    pick(undefined);
                  })
                }
              >
                Save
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
  refresh,
  onSaved,
  beside,
}: {
  member?: Member;
  taken?: ReadonlySet<string>;
  refresh: () => Promise<void>;
  onSaved: () => void;
  beside?: ReactNode;
}) {
  const [owner, setOwner] = useState(member?.owner ?? "");
  const [displayName, setDisplayName] = useState(member?.displayName ?? "");
  const [email, setEmail] = useState(member?.email ?? "");
  const [role, setRole] = useState<Member["role"]>(member?.role ?? "member");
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
        await api.setMember({
          owner: id,
          displayName,
          email: email.trim(),
          role,
          keepDisabled: true,
        });
        await refresh();
      }}
      onSaved={onSaved}
      beside={beside}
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
      {owner !== "" && why !== undefined && <p className="quiet">{why}</p>}
    </SaveForm>
  );
}
