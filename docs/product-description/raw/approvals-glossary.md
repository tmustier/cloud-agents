# Glossary additions: approvals and next steps

Terms used in [chat/approvals.md](../chat/approvals.md) and [chat/next-steps.md](../chat/next-steps.md) that the glossary does not have.

**Gated tool.** A tool an agent may call only after its owner approved that call. A tool is gated when its connector is set to "Ask first" (`write`), the tool is not a read, and it is on neither the connector's free list nor its blocked list. The built-in case is Superhuman's sending; every changing tool of an MCP server the owner added is gated by default. The agent sees such tools marked "needs owner approval" when it searches for them. The page has no word for it; Settings says "A tool that changes something waits for your approval".

**Key (of an approval).** A 64-character digest of the tool's name and the call's exact arguments. Slack and the CLI show its first 8 characters. It does not identify a call: two calls with the same tool and arguments, from two agents or from one agent twice, have the same key. The page, Pi and new Slack buttons name a call by key, agent and tool task together; the CLI sends the key or a prefix alone.

**Orphaned approval.** An approval that is still pending on the Worker although the run that asked for it is over, because the run or the agent was stopped. Its card still shows and its buttons still work, but nothing is waiting for the answer: approving it runs nothing. It ends when decided or after its 24 hours. The product has no name or sign for it; these documents need one because it is reachable with one press of Stop.

**Collapsed and opened (card).** A card above the list starts *collapsed*: the arguments run together on at most two lines ("to: … · body: …") with "Show all of it". *Opened*, it lists each argument under its name and shows the deadline. A card in the chat is always opened. Opening cannot be undone and is not remembered.

**Armed.** A button that has been pressed once and will act on the next press, for a short time: "Ship" for 5 seconds ("Press again to ship"), the title bar's archive button for 3 seconds. Nothing but time disarms "Ship".

**Sends at once.** Said of a button in the next steps whose single press sends a message to the agent: "Yes", "No" and "Review", marked with a small arrow. The other replies only put their text in the message box.
