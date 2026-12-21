---------------------------- MODULE TenantIsolation ----------------------------
\* Models multi-user Directory authentication, per-owner Control isolation,
\* OAuth callback state routing, and Slack thread ownership enforcement.
EXTENDS FiniteSets

CONSTANTS Owners, Tokens, States

VARIABLES
    userActive,        \* [Owners -> BOOLEAN]
    tokenOwner,        \* [Tokens -> Owners]
    tokenRevoked,      \* [Tokens -> BOOLEAN]
    oauthStateOwner,   \* [States -> Owners \cup {"none"}]
    threadOwner,       \* "none" \cup Owners
    lastAccess,        \* [actor |-> Owners, target |-> Owners, ok |-> BOOLEAN]
    lastOAuthDelivery  \* [state |-> States, owner |-> Owners, initiator |-> Owners]

vars == <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, threadOwner, lastAccess, lastOAuthDelivery>>

TypeOK ==
    /\ userActive \in [Owners -> BOOLEAN]
    /\ tokenOwner \in [Tokens -> Owners]
    /\ tokenRevoked \in [Tokens -> BOOLEAN]
    /\ oauthStateOwner \in [States -> Owners \cup {"none"}]
    /\ threadOwner \in Owners \cup {"none"}

Init ==
    /\ userActive = [o \in Owners |-> TRUE]
    /\ tokenOwner \in [Tokens -> Owners]
    /\ tokenRevoked = [t \in Tokens |-> FALSE]
    /\ oauthStateOwner = [s \in States |-> "none"]
    /\ threadOwner = "none"
    /\ lastAccess = [actor |-> "none", target |-> "none", ok |-> FALSE]
    /\ lastOAuthDelivery = [delivered |-> FALSE, owner |-> "none", initiator |-> "none"]

\* Admin disables a member user and atomically revokes all their tokens.
DisableUser(o) ==
    /\ userActive[o]
    /\ userActive' = [userActive EXCEPT ![o] = FALSE]
    /\ tokenRevoked' = [t \in Tokens |-> IF tokenOwner[t] = o THEN TRUE ELSE tokenRevoked[t]]
    /\ UNCHANGED <<tokenOwner, oauthStateOwner, threadOwner, lastAccess, lastOAuthDelivery>>

\* Owner or admin revokes a single token.
RevokeToken(t) ==
    /\ ~tokenRevoked[t]
    /\ tokenRevoked' = [tokenRevoked EXCEPT ![t] = TRUE]
    /\ UNCHANGED <<userActive, tokenOwner, oauthStateOwner, threadOwner, lastAccess, lastOAuthDelivery>>

\* Authenticated API call with token t always routes strictly to tokenOwner[t]'s Control DO.
ApiRequest(t) ==
    /\ IF ~tokenRevoked[t] /\ userActive[tokenOwner[t]]
       THEN lastAccess' = [actor |-> tokenOwner[t], target |-> tokenOwner[t], ok |-> TRUE]
       ELSE lastAccess' = [actor |-> tokenOwner[t], target |-> "none", ok |-> FALSE]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, threadOwner, lastOAuthDelivery>>

\* User o starts an OAuth connect flow registering fresh state s.
StartOAuth(o, s) ==
    /\ userActive[o]
    /\ oauthStateOwner[s] = "none"
    /\ oauthStateOwner' = [oauthStateOwner EXCEPT ![s] = o]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, threadOwner, lastAccess, lastOAuthDelivery>>

\* OAuth provider redirects to /connectors/callback?state=s; Directory consumes s and routes to initiator.
CompleteOAuth(s) ==
    /\ oauthStateOwner[s] /= "none"
    /\ LET initiator == oauthStateOwner[s] IN
       /\ oauthStateOwner' = [oauthStateOwner EXCEPT ![s] = "none"]
       /\ lastOAuthDelivery' = [delivered |-> TRUE, owner |-> initiator, initiator |-> initiator]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, threadOwner, lastAccess>>

\* Slack message in a thread: binds thread on first message; subsequent messages from other owners are rejected.
SlackMessage(o) ==
    /\ userActive[o]
    /\ IF threadOwner = "none"
       THEN /\ threadOwner' = o
            /\ lastAccess' = [actor |-> o, target |-> o, ok |-> TRUE]
       ELSE IF threadOwner = o
            THEN /\ threadOwner' = threadOwner
                 /\ lastAccess' = [actor |-> o, target |-> threadOwner, ok |-> TRUE]
            ELSE /\ threadOwner' = threadOwner
                 /\ lastAccess' = [actor |-> o, target |-> threadOwner, ok |-> FALSE]
    /\ UNCHANGED <<userActive, tokenOwner, tokenRevoked, oauthStateOwner, lastOAuthDelivery>>

Next ==
    \/ \E o \in Owners : DisableUser(o)
    \/ \E t \in Tokens : RevokeToken(t)
    \/ \E t \in Tokens : ApiRequest(t)
    \/ \E o \in Owners, s \in States : StartOAuth(o, s)
    \/ \E s \in States : CompleteOAuth(s)
    \/ \E o \in Owners : SlackMessage(o)

Spec == Init /\ [][Next]_vars

\* Safety 1: No granted request ever crosses from actor to a different owner's tenant.
NoCrossTenantAccess ==
    lastAccess.ok => lastAccess.actor = lastAccess.target

\* Safety 2: Disabled users have no active (unrevoked) tokens.
DisabledUsersHaveNoActiveTokens ==
    \A t \in Tokens : ~userActive[tokenOwner[t]] => tokenRevoked[t]

\* Safety 3: Every delivered OAuth callback routes strictly to the initiating owner.
OAuthDeliveredToInitiator ==
    lastOAuthDelivery.delivered => lastOAuthDelivery.owner = lastOAuthDelivery.initiator

================================================================================
