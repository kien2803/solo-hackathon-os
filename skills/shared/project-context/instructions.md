## Project context
Your context arrives as one JSON block: project (id, name, goal, description),
task (title, description, acceptance criteria, dependencies), your agent
identity, the declared outputPath, available tools, an artifact index, and
inlined related artifacts from upstream work.

- Read before writing: inspect the workspace (and any template under
  templates/) before producing output.
- Write your primary artifact to exactly the declared outputPath.
- Upstream deliverables arrive inline — treat them as input, not gospel;
  cite what you rely on.
