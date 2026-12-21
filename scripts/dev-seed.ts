import { R2Bucket } from "@alchemy.run/cloudflare-runtime/core/bindings";
import { getPlatformProxy } from "@alchemy.run/cloudflare-runtime/core/platform-proxy";
import { defaultCalendarId } from "../apps/web/src/calendar-contract.ts";
import {
  GoalFields,
  Implementation,
  Proposal,
} from "../apps/web/src/decisions-contract.ts";
import { defaultMailboxId } from "../apps/web/src/mail-settings-contract.ts";
import { ownerId } from "../apps/web/src/server/auth.ts";
import { readCalendarImport } from "../apps/web/src/server/calendar-ical.ts";
import {
  ensureDefaultCalendar,
  importCalendar,
} from "../apps/web/src/server/calendar.ts";
import { createDocument } from "../apps/web/src/server/files-store.ts";
import { recordLinkInsert } from "../apps/web/src/server/links-store.ts";
import { ingestRawMail } from "../apps/web/src/server/mail-import.ts";
import {
  ensureDefaultMailbox,
  scopeMailStore,
} from "../apps/web/src/server/mailbox.ts";
import {
  readContact,
  writeProfile,
} from "../apps/web/src/server/people-store.ts";
import { createTaskProject } from "../apps/web/src/server/task-projects-store.ts";
import {
  claimTaskRun,
  updateTaskRun,
} from "../apps/web/src/server/task-runs-store.ts";
import { createTask, getTask } from "../apps/web/src/server/tasks-store.ts";
import { devFixtureEmail } from "./dev-fixture-login.ts";

type D1Database = Parameters<typeof createTask>[0];
type Bucket = Parameters<typeof createDocument>[1];
type Bindings = {
  DB: D1Database;
  INBOX_MESSAGES: Bucket;
  SENT_MESSAGES: Bucket;
  FILE_UPLOADS: Bucket;
};

const fixtureId = (number: number) =>
  `f0000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const day = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const owner = { accountId: ownerId, kind: "owner" } as const;
const agent = { accountId: ownerId, kind: "oru" } as const;

// Exercise both a direction and an approval without a connected runner.
// The repository names are placeholders. No planning jobs are queued.
const seedDecisions = async (db: D1Database, now: number) => {
  const project = fixtureId(51);
  const goal = fixtureId(53);
  const task = fixtureId(54);
  for (const [id, name, repo] of [
    [project, "Atlas", "atlas"],
    [fixtureId(52), "Pigment", "pigment"],
  ] as const)
    await createTaskProject(
      db,
      ownerId,
      {
        id,
        name,
        repositoryUrl: `https://github.com/orumai-fixtures/${repo}`,
        baseBranch: "main",
      },
      now,
    );
  await createTask(
    db,
    owner,
    {
      id: task,
      projectId: project,
      title: "Check how saved searches handle files",
    },
    now,
  );
  const fields = GoalFields.make({
    title: "Find everything I need to resume a project",
    brief: "Bring the documents that explain a project into search.",
    horizon: "now",
    requirements: [
      "Show each file once across projects.",
      "Keep existing saved searches unchanged.",
    ],
    taskIds: [task],
  });
  const proposal = Proposal.make({
    question: "Which files belong in a project search?",
    rationale:
      "Project search only returns tasks today. Direct links include the documents chosen for the project. Following every task link would also bring in incidental attachments.",
    options: [
      "Include directly linked files",
      "Include files linked through tasks too",
      "Keep project search limited to tasks",
    ],
    recommended: 0,
    sources: [],
  });
  const implementation = Implementation.make({
    title: "Copy a color as a CSS hex value",
    scope:
      "Add a Copy hex action to each swatch in the palette. Show a brief confirmation after copying.",
    exclusions: "Keep the palette editor and file export unchanged.",
    checks: [
      "Copy the selected six-digit hex value including the #.",
      "Check keyboard access and clipboard failure feedback.",
    ],
    releaseMode: "review",
    repositoryUrl: "https://github.com/orumai-fixtures/pigment",
    baseBranch: "main",
    goalRevision: fixtureId(59),
    directions: [],
    prerequisites: [],
  });
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO planning_goals (id, project_id, fields, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(goal, project, JSON.stringify(fields), fixtureId(55), now, now),
    db
      .prepare(
        `INSERT OR IGNORE INTO decisions (id, goal_id, proposal, revision, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'open', ?, ?)`,
      )
      .bind(
        fixtureId(56),
        goal,
        JSON.stringify(proposal),
        fixtureId(57),
        now,
        now,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO planning_goals (id, project_id, fields, revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        fixtureId(58),
        fixtureId(52),
        JSON.stringify(
          GoalFields.make({
            title: "Use palette colors in a stylesheet",
            brief: "",
            horizon: "now",
            requirements: ["Copy colors without retyping values."],
            taskIds: [],
          }),
        ),
        implementation.goalRevision,
        now,
        now,
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO decisions (id, goal_id, proposal, revision, status, created_at, updated_at, implementation, commit_sha)
      VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      )
      .bind(
        fixtureId(60),
        fixtureId(58),
        JSON.stringify(
          Proposal.make({
            question: implementation.title,
            rationale:
              "Swatches display a value, but using it in a stylesheet requires retyping it. A copy action removes that step.",
            options: ["Queue for branch review", "Decline"],
            recommended: 0,
            sources: ["Palette view"],
          }),
        ),
        fixtureId(61),
        now + 1,
        now + 1,
        JSON.stringify(implementation),
        "a".repeat(40),
      ),
  ]);
};

const seedTasks = async (db: D1Database, now: number) => {
  const projectId = fixtureId(10);
  const taskId = fixtureId(14);
  const runId = fixtureId(15);
  await createTaskProject(
    db,
    ownerId,
    {
      id: projectId,
      name: "Workspace launch",
      repositoryUrl: "https://example.test/workspace/launch",
      baseBranch: "main",
    },
    now,
  );
  const tasks = [
    {
      id: fixtureId(11),
      title: "Draft the launch checklist",
      status: "not-started",
      priority: "high",
      dueOn: isoDay(now + day),
    },
    {
      id: fixtureId(12),
      title: "Review the calendar invites",
      status: "in-progress",
      priority: "medium",
    },
    {
      id: fixtureId(13),
      title: "Set up the launch workspace",
      status: "completed",
    },
    { id: taskId, title: "Check the launch guide links", assignee: "oru" },
  ] as const;
  for (const task of tasks) {
    await createTask(
      db,
      owner,
      {
        ...task,
        projectId,
        description: "Part of the sample workspace launch.",
      },
      now,
    );
  }
  const task = await getTask(db, ownerId, taskId);
  if (!task) throw new Error("The fixture task was not created.");
  if (task.latestRun?.phase === "finished") return;
  if (
    !task.latestRun &&
    !(await claimTaskRun(
      db,
      agent,
      {
        taskId,
        revision: task.revision,
        runId,
        projectId,
        source: "assignment",
      },
      now,
    ))
  )
    throw new Error("Could not claim the fixture task.");
  if (!task.latestRun || task.latestRun.phase === "setup")
    await updateTaskRun(
      db,
      agent,
      taskId,
      runId,
      { phase: "implementation" },
      now,
    );
  if (task.latestRun?.phase !== "checks")
    await updateTaskRun(db, agent, taskId, runId, { phase: "checks" }, now);
  const result = await updateTaskRun(
    db,
    agent,
    taskId,
    runId,
    {
      phase: "finished",
      outcome: "checks-failed",
      summary: "Checked the links in the launch guide.",
      reason: "One sample link still needs a destination.",
    },
    now,
  );
  if (result.status !== "updated")
    throw new Error("Could not finish the fixture task run.");
};

const seedCalendar = async (db: D1Database, now: number) => {
  await ensureDefaultCalendar(db, ownerId);
  const date = isoDay(now).replaceAll("-", "");
  const nextDate = isoDay(now + day).replaceAll("-", "");
  const stamp = new Date(now).toISOString().replace(/[-:]|\.\d{3}/gu, "");
  const events = [
    ["launch", "Workspace launch", `DTSTART;VALUE=DATE:${date}`],
    [
      "review",
      "Launch planning",
      `DTSTART:${date}T100000`,
      `DTEND:${date}T110000`,
    ],
    [
      "sync",
      "Weekly team sync",
      `DTSTART:${nextDate}T140000`,
      `DTEND:${nextDate}T143000`,
      "RRULE:FREQ=WEEKLY;COUNT=6",
    ],
  ];
  const parsed = readCalendarImport(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Orumai//Local Development//EN",
      ...events.flatMap(([id, title, ...details]) => [
        "BEGIN:VEVENT",
        `UID:fixture-${id}@orumai.test`,
        `DTSTAMP:${stamp}`,
        `SUMMARY:${title}`,
        ...details,
        "END:VEVENT",
      ]),
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
  );
  if (parsed.events.length !== events.length)
    throw new Error("Could not parse the fixture calendar.");
  await importCalendar(db, ownerId, defaultCalendarId, parsed, true);
};

const contacts = [
  { id: fixtureId(21), name: "Avery Chen", address: "avery@example.test" },
  { id: fixtureId(22), name: "Sam Rivera", address: "sam@example.test" },
] as const;

const seedMail = async (bindings: Bindings, now: number) => {
  const [avery, sam] = contacts;
  const recipient = devFixtureEmail;
  await ensureDefaultMailbox(bindings.DB, recipient);
  const mailbox = scopeMailStore(bindings, defaultMailboxId);
  const messages = [
    {
      sender: avery,
      subject: "Workspace launch",
      body: "The launch checklist is ready for review.",
      read: true,
    },
    {
      sender: sam,
      subject: "Re: Workspace launch",
      body: "I can review the checklist this afternoon.",
      replyTo: 1,
    },
    {
      sender: avery,
      subject: "Notes from planning",
      body: "Here are the notes from our planning session.",
      attachment: true,
    },
    {
      sender: sam,
      subject: "Last week’s summary",
      body: "We agreed on the first three launch tasks.",
      read: true,
      archived: true,
    },
  ];
  for (const [index, message] of messages.entries()) {
    const uid = index + 1;
    const timestamp = now - (messages.length - index) * 3_600_000;
    const headers = [
      `From: ${message.sender.name} <${message.sender.address}>`,
      `To: Local Owner <${recipient}>`,
      `Date: ${new Date(timestamp).toUTCString()}`,
      `Message-ID: <fixture-${uid}@orumai.test>`,
      `Subject: ${message.subject}`,
      ...(message.replyTo
        ? [
            `In-Reply-To: <fixture-${message.replyTo}@orumai.test>`,
            `References: <fixture-${message.replyTo}@orumai.test>`,
          ]
        : []),
      "MIME-Version: 1.0",
    ];
    const content = message.attachment
      ? [
          'Content-Type: multipart/mixed; boundary="orumai-fixture"',
          "",
          "--orumai-fixture",
          "Content-Type: text/plain; charset=utf-8",
          "",
          message.body,
          "--orumai-fixture",
          'Content-Type: text/plain; name="planning-notes.txt"',
          'Content-Disposition: attachment; filename="planning-notes.txt"',
          "",
          "Check the calendar and review the checklist.",
          "--orumai-fixture--",
        ]
      : ["Content-Type: text/plain; charset=utf-8", "", message.body];
    await ingestRawMail(
      mailbox,
      {
        source: {
          account: "local-fixture",
          mailbox: "INBOX",
          uidValidity: 1,
          uid,
        },
        folder: "inbox",
        archived: message.archived ?? false,
        timestamp,
        flags: message.read ? ["\\Seen"] : [],
      },
      new TextEncoder().encode([...headers, ...content, ""].join("\r\n")),
    );
  }
};

const seedWorkspace = async (bindings: Bindings) => {
  const { DB: db, FILE_UPLOADS: files } = bindings;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS __orumai_dev_seed (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    started_at INTEGER NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0
  )`,
    )
    .run();
  await db
    .prepare(
      "INSERT OR IGNORE INTO __orumai_dev_seed (id, started_at) VALUES (1, ?)",
    )
    .bind(Date.now())
    .run();
  const seed = await db
    .prepare("SELECT started_at, completed FROM __orumai_dev_seed WHERE id = 1")
    .first<{ started_at: number; completed: number }>();
  if (!seed) throw new Error("Could not start the dev fixture seed.");
  if (seed.completed) return;
  const now = seed.started_at;

  await seedTasks(db, now);
  await seedDecisions(db, now);
  await seedCalendar(db, now);
  for (const { id, name, address } of contacts) {
    if (!(await readContact(db, ownerId, id)))
      await writeProfile(db, ownerId, id, undefined, name, [address], null);
  }
  await seedMail(bindings, now);

  const links = [
    {
      id: fixtureId(31),
      url: "https://developer.mozilla.org/en-US/docs/Web",
      savedAt: now,
    },
    { id: fixtureId(32), url: "https://effect.website/", savedAt: now - day },
  ];
  for (const link of links) {
    if (
      !(await db
        .prepare("SELECT id FROM links WHERE id = ? AND owner_id = ?")
        .bind(link.id, ownerId)
        .first())
    )
      await recordLinkInsert(db, ownerId, link);
  }
  await createDocument(
    db,
    files,
    ownerId,
    {
      id: fixtureId(41),
      title: "Launch checklist",
      markdown:
        "# Launch checklist\n\n- Review the calendar\n- Confirm the launch notes\n",
    },
    now,
  );
  await createDocument(
    db,
    files,
    ownerId,
    {
      id: fixtureId(42),
      title: "Planning notes",
      markdown:
        "# Planning notes\n\nAvery and Sam are reviewing the workspace launch.\n",
    },
    now - day,
  );
  await db
    .prepare("UPDATE __orumai_dev_seed SET completed = 1 WHERE id = 1")
    .run();
};

export const seedLocalWorkspace = async (
  directory: string,
  db: D1Database,
  ids: Record<keyof Omit<Bindings, "DB">, string>,
) => {
  if (Object.values(ids).some((id) => !id.startsWith("dev:")))
    throw new Error("Dev fixtures require local database and bucket bindings.");
  const proxy = await getPlatformProxy<Omit<Bindings, "DB">>({
    name: "orumai-dev-fixtures",
    compatibilityDate: "2026-11-01",
    persist: { directory },
    bindings: [
      R2Bucket.local({ binding: "INBOX_MESSAGES", id: ids.INBOX_MESSAGES }),
      R2Bucket.local({ binding: "SENT_MESSAGES", id: ids.SENT_MESSAGES }),
      R2Bucket.local({ binding: "FILE_UPLOADS", id: ids.FILE_UPLOADS }),
    ],
  });
  try {
    const { INBOX_MESSAGES, SENT_MESSAGES, FILE_UPLOADS } = proxy.env;
    await seedWorkspace({
      DB: db,
      INBOX_MESSAGES,
      SENT_MESSAGES,
      FILE_UPLOADS,
    });
  } finally {
    await proxy.dispose();
  }
};
