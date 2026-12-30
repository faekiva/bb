Finds threads by what they were about, not only by the words in them. Search for "phone notifications not arriving" and you also get the thread called "Notifications not firing until refresh".

Results show under **Related** in the thread search (the command palette) and in Thread graph. `bb thread search --semantic` prints them.

It needs a memory service that keeps vectors of your Pi sessions; set its address in this plugin's settings. The memory service shortlists the closest sessions and reranks them with Jev before answering. bb sends it your search text and the session ids it may search; the memory service holds the reranker's provider credential, so no model key is configured in bb.

Threads of other agents aren't in it. A thread's latest messages can be found after the next Pi session starts on its machine.
