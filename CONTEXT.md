# Orumai

In Orumai's product model, everything is an **Item**. A task, an email, a
password, a folder and a tag all have identities of their own.

## Language

**Soup** is the collection of **Items** and their **Relationships** across Orumai.

**Account** identifies the person acting in Orumai.

**Workspace** is a container for its own **Soup**. It has an **Owner** and may
have **Members**. An account can belong to several workspaces. Each account
starts with a workspace it owns, which can grow through membership.

**Item** is the common name for any record in Orumai.

**Kind** is the type of an **Item**, such as a task or a document.

**Relationship** is a named connection between **Items**.

**Project** groups work and its context, including the repository and base
branch when configured.

**Task** describes work to do and tracks responsibility and progress.

**Goal** is an outcome a project is pursuing, with criteria for success.

**Document** is an authored file that can hold a brief, design or specification.

**Decision** is a request for judgement with a recorded history of discussion
and resolutions.

**Run** is one attempt by the runner to carry out a **Task**.

**Detail view** is the presentation of one **Item** together with its properties,
content and **Relationships**.

**Item query** selects and orders **Items** for a view. It can combine a
**Kind**, title words, tags and a **Relationship** to another **Item**.

**Collection view** presents the results of an **Item query** as a list or
table. It defines the visible columns, groups and actions for each row.

An embedded **Collection view** can use the item open in a **Detail view**
as its context. For example, the Files section on every project shows the
files linked to that particular project.

**Saved view** is an **Item** that names a query and its presentation.
Opening it runs the query against the records the viewer can currently read.

## Relationships

- An **Item** can appear in many places and keep the same identity.
- A **Relationship** can be read from either end. A task **Belongs to** a
  project, and the project **Contains** that task. Both describe the same
  project assignment.
- A **Task** can contribute to several **Goals** in its project. Linking a
  task to a goal leaves its assignment and prerequisites unchanged.
- A **Decision** currently belongs to one **Goal**. Saving direction
  records an answer without authorizing a **Run**. Approving a task
  proposal creates one **Task** linked to the goal and authorizes the
  reviewed scope and release mode.
- A **Dependency** connects two tasks. If Publish **Depends on** Review,
  Review **Blocks** Publish. A task cannot depend on itself, even indirectly.
  **Upstream of** finds all prerequisites and **Downstream of** finds all
  dependents, including those several steps away.
- **Ready to start** means a task hasn't started and all its prerequisites
  are complete. An active task is **Blocked** if any prerequisite is
  unfinished. A canceled prerequisite stays in the chain until someone
  removes the dependency or completes that task.
- The runner can claim a **Ready to start** task in a configured project
  when it has the **ready** tag or is assigned to **Oru**. A dependency
  orders work without assigning it. A manual prerequisite can therefore
  pause a sequence until someone marks it complete.
- **Related** is a symmetric **Relationship**. Linking a task and a document
  once puts each in the other's **Detail view**. Unlinking preserves both.
- A **Tag** is an **Item**. Its **Tagged items** list shows tasks and files
  carrying that tag. Its **Related** list can include a saved link to a
  guide. Removing that link leaves the tag assignments intact.
- A **Saved link** is an **Item** whose title is a website URL. Its
  **Detail view** shows the URL, save date and **Relationships**.
- **Related to** finds direct relationships to one **Item**. In Tasks this
  includes explicit links, dependencies in either direction, project
  assignments and tags. A saved Files view can show all documents explicitly
  linked to a project.
- Each **Kind** can have its own **Detail view** built from shared parts.
- The **Related** list shows an **Item query** from the current **Item**.
  Its rows reflect the linked items' current titles.
- Linking a **Saved view** to a task lets you open that view from the task.
  The link stays in place even when the task no longer matches the query.

## Example dialogue

> **Developer** — Is the project shown beside a task's status just a field?
>
> **Designer** — It's a related **Item**. Open it and the same task appears
> in the project's task list.

See [How Orumai represents work](doc/work-model.md) for the proposed
relationship between goals, tasks and execution authority.
