---------------------------- MODULE TenantIsolation ----------------------------
\* Models multi-user Directory authentication, per-owner Control isolation,
\* OAuth callback state routing, and Slack thread ownership enforcement.
\* Each owner has one agent, which they may share with the workspace: to "view" lets the
\* other members read it, to "prompt" lets them send it messages too (src/sharing.ts).
\* Whatever else there is to do with an agent, and everything in Control, stays its owner's.
EXTENDS FiniteSets

CONSTANTS Owners, Tokens, States

VARIABLES
    userActive,        \* [Owners -> BOOLEAN]
    tokenOwner,        \* [Tokens -> Owners]
    tokenRevoked,      \* [Tokens -> BOOLEAN]
    oauthStateOwner,   \* [States -> Owners \cup {"none"}]
    threadOwner,       \* "none" \cup Owners
    sharing,           \* [Owners -> Sharings]: how each owner's agent is shared
    lastAccess,        \* [actor |-> Owners, target |-> Owners, ok |-> BOOLEAN, need |-> Needs, via |-> Sharings]
    lastOAuthDelivery  \* [state |-> States, owner |-> Owners, initiator |-> Owners]

vars == <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, threadOwner, sharing, lastAccess, lastOAuthDelivery>>

Sharings == {"private", "view", "prompt"}
\* What a call needs of the agent it is about: to read it, to prompt it, or to be its owner.
Needs == {"read", "prompt", "own"}

\* Whether an agent shared as `how` lets a member who is not its owner do what needs `need`.
Shared(how, need) ==
    \/ need = "read" /\ how \in {"view", "prompt"}
    \/ need = "prompt" /\ how = "prompt"

TypeOK ==
    /\ userActive \in [Owners -> BOOLEAN]
    /\ tokenOwner \in [Tokens -> Owners]
    /\ tokenRevoked \in [Tokens -> BOOLEAN]
    /\ oauthStateOwner \in [States -> Owners \cup {"none"}]
    /\ threadOwner \in Owners \cup {"none"}
    /\ sharing \in [Owners -> Sharings]

Init ==
    /\ userActive = [o \in Owners |-> TRUE]
    /\ tokenOwner \in [Tokens -> Owners]
    /\ tokenRevoked = [t \in Tokens |-> FALSE]
    /\ oauthStateOwner = [s \in States |-> "none"]
    /\ threadOwner = "none"
    /\ sharing = [o \in Owners |-> "private"]
    /\ lastAccess = [actor |-> "none", target |-> "none", ok |-> FALSE, need |-> "own", via |-> "private"]
    /\ lastOAuthDelivery = [delivered |-> FALSE, owner |-> "none", initiator |-> "none"]

\* Admin disables a member user and atomically revokes all their tokens.
DisableUser(o) ==
    /\ userActive[o]
    /\ userActive' = [userActive EXCEPT ![o] = FALSE]
    /\ tokenRevoked' = [t \in Tokens |-> IF tokenOwner[t] = o THEN TRUE ELSE tokenRevoked[t]]
    /\ UNCHANGED <<tokenOwner, oauthStateOwner, threadOwner, sharing, lastAccess, lastOAuthDelivery>>

\* Owner or admin revokes a single token.
RevokeToken(t) ==
    /\ ~tokenRevoked[t]
    /\ tokenRevoked' = [tokenRevoked EXCEPT ![t] = TRUE]
    /\ UNCHANGED <<userActive, tokenOwner, oauthStateOwner, threadOwner, sharing, lastAccess, lastOAuthDelivery>>

\* Authenticated API call with token t for what Control holds (sign-ins, connections, secrets, approvals)
\* always routes strictly to tokenOwner[t]'s Control DO.
ApiRequest(t) ==
    /\ IF ~tokenRevoked[t] /\ userActive[tokenOwner[t]]
       THEN lastAccess' = [actor |-> tokenOwner[t], target |-> tokenOwner[t], ok |-> TRUE, need |-> "own", via |-> "private"]
       ELSE lastAccess' = [actor |-> tokenOwner[t], target |-> "none", ok |-> FALSE, need |-> "own", via |-> "private"]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, threadOwner, sharing, lastOAuthDelivery>>

\* The owner of a valid token shares their own agent, or makes it private again.
SetSharing(t, how) ==
    /\ ~tokenRevoked[t] /\ userActive[tokenOwner[t]]
    /\ sharing' = [sharing EXCEPT ![tokenOwner[t]] = how]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, threadOwner, lastAccess, lastOAuthDelivery>>

\* Authenticated call about the agent of owner o. It is granted to o, and to another member only for what o
\* shared it for, while o is active.
AgentRequest(t, o, need) ==
    /\ LET actor == tokenOwner[t]
           granted == /\ ~tokenRevoked[t]
                      /\ userActive[actor]
                      /\ \/ actor = o
                         \/ userActive[o] /\ Shared(sharing[o], need)
       IN lastAccess' = [actor |-> actor, target |-> o, ok |-> granted, need |-> need, via |-> sharing[o]]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, threadOwner, sharing, lastOAuthDelivery>>

\* User o starts an OAuth connect flow registering fresh state s.
StartOAuth(o, s) ==
    /\ userActive[o]
    /\ oauthStateOwner[s] = "none"
    /\ oauthStateOwner' = [oauthStateOwner EXCEPT ![s] = o]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, threadOwner, sharing, lastAccess, lastOAuthDelivery>>

\* OAuth provider redirects to /connectors/callback?state=s; Directory consumes s and routes to initiator.
CompleteOAuth(s) ==
    /\ oauthStateOwner[s] /= "none"
    /\ LET initiator == oauthStateOwner[s] IN
       /\ oauthStateOwner' = [oauthStateOwner EXCEPT ![s] = "none"]
       /\ lastOAuthDelivery' = [delivered |-> TRUE, owner |-> initiator, initiator |-> initiator]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, threadOwner, sharing, lastAccess>>

\* Slack message in a thread: binds thread on first message; subsequent messages from other owners are rejected.
SlackMessage(o) ==
    /\ userActive[o]
    /\ IF threadOwner = "none"
       THEN /\ threadOwner' = o
            /\ lastAccess' = [actor |-> o, target |-> o, ok |-> TRUE, need |-> "own", via |-> "private"]
       ELSE IF threadOwner = o
            THEN /\ threadOwner' = threadOwner
                 /\ lastAccess' = [actor |-> o, target |-> threadOwner, ok |-> TRUE, need |-> "own", via |-> "private"]
            ELSE /\ threadOwner' = threadOwner
                 /\ lastAccess' = [actor |-> o, target |-> threadOwner, ok |-> FALSE, need |-> "own", via |-> "private"]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, sharing, lastOAuthDelivery>>

Next ==
    \/ \E o \in Owners : DisableUser(o)
    \/ \E t \in Tokens : RevokeToken(t)
    \/ \E t \in Tokens : ApiRequest(t)
    \/ \E t \in Tokens, how \in Sharings : SetSharing(t, how)
    \/ \E t \in Tokens, o \in Owners, need \in Needs : AgentRequest(t, o, need)
    \/ \E o \in Owners, s \in States : StartOAuth(o, s)
    \/ \E s \in States : CompleteOAuth(s)
    \/ \E o \in Owners : SlackMessage(o)

Spec == Init /\ [][Next]_vars

\* Safety 1: A granted request crosses from actor to a different owner's tenant only for an agent,
\* and only for what that owner had shared it for.
CrossTenantAccessOnlyAsShared ==
    (lastAccess.ok /\ lastAccess.actor /= lastAccess.target) =>
        \/ lastAccess.need = "read" /\ lastAccess.via /= "private"
        \/ lastAccess.need = "prompt" /\ lastAccess.via = "prompt"

\* Safety 1b: What needs the owner is granted to nobody else, however the agent is shared.
OwnersCallsStayWithOwner ==
    (lastAccess.ok /\ lastAccess.need = "own") => lastAccess.actor = lastAccess.target

\* Safety 2: Disabled users have no active (unrevoked) tokens.
DisabledUsersHaveNoActiveTokens ==
    \A t \in Tokens : ~userActive[tokenOwner[t]] => tokenRevoked[t]

\* Safety 3: Every delivered OAuth callback routes strictly to the initiating owner.
OAuthDeliveredToInitiator ==
    lastOAuthDelivery.delivered => lastOAuthDelivery.owner = lastOAuthDelivery.initiator

================================================================================
