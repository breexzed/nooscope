# Noöscope

Toolkit for visualizing idea spaces & their evolution over time.

A simple tool that solves a simple problem, and lets network effects do the rest.

## Why

Say you're a researcher, and you want to understand how Twitter and Bluesky react differently to the same post. Right now, the only way to compare them is to read all of the replies yourself and take notes as you go. That takes a long time, and what you end up noticing tends to depend on which arguments you already agree with.

Noöscope takes those replies and lays them out as a map instead. Each reply becomes a dot, replies that say similar things land near each other, and each platform gets its own colour. The groups that form are the topics people are actually arguing about. A group in one colour is a topic only one platform is talking about, while a mixed group is a topic both platforms share.

The map shows what people talk about, not what they think about it. A mixed group could mean both platforms agree, or that they're arguing against each other. To find out which, you still read the replies in that group. Noöscope doesn't replace reading; it tells you where to read. Instead of hundreds of replies, you open the group that interests you.

The map isn't free of judgement. A language model ([set in `src/pipeline/embed.mjs`](../src/pipeline/embed.mjs), currently OpenAI's `text-embedding-3-small`) decides which replies count as similar. Its judgement is consistent across every reply, but it isn't neutral: you're trading your own bias for the model's.

<!-- TODO: link a pros/cons page on embedding-based similarity once written (step 3 of the arc). -->


## Towards an open database

Noöscope is built on the principles of open data. When a researcher has made their map, they can decide to open the data their map was built on. This way different researchers can contribute to an open database of internet discourses, which others around the world can freely sample for their research.

Beyond saving time by not having to scrape discourses over again, an open database creates an environment where more people are able to look at the same data from different perspectives, with different interests in mind. One researcher trades their bias for the language model's, but many researchers reading the same map can catch each other's blind spots. Because everyone has the same map, a finding is something others can open and verify, not something they have to take on trust alone.

Noöscope facilitates findings by allowing researchers to add notes to their view of a map. With observations sitting next to the data, the next researcher can start from what others have noticed, and either push against it or support it. Our goal is for this to grow into an internet commons of discourses: a shared resource that belongs to no one in particular, which everyone can use and add to.
