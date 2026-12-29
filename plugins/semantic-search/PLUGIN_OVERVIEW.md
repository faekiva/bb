Finds threads by what they were about, not only by the words in them. Search for "phone notifications not arriving" and you also get the thread called "Notifications not firing until refresh".

Results show under **Related** in the thread search (the command palette) and in Thread graph, below the matches bb finds by itself. `bb thread search --semantic` prints them.

It needs a memory service that keeps vectors of your Pi sessions; set its address in this plugin's settings. Threads of other agents aren't in it. bb sends the service your search text. A thread's latest messages can be found after the next Pi session starts on its machine.
