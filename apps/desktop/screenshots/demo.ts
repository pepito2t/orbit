import { NOTIFICATION_KINDS } from "../src/app/NotificationSettings";
import type {
  AppInfo,
  Backlink_Serialize,
  BadgeCounts,
  Block_Serialize,
  BlockKind,
  BlockSummary_Serialize,
  BranchView_Serialize,
  CalendarAccountView_Serialize,
  CalendarView_Serialize,
  ChatView_Serialize,
  CodeAgentView_Serialize,
  CodeSessionView_Serialize,
  CommitView,
  Contributor_Serialize,
  DiffView_Serialize,
  DriveAccountView_Serialize,
  DriveFileView_Serialize,
  EventView_Serialize,
  FeedItem_Serialize,
  FileView_Serialize,
  ForgeAccountView_Serialize,
  ForgeItemView_Serialize,
  InviteView_Serialize,
  ItemDetailView_Serialize,
  JobView_Serialize,
  KanbanBoard_Serialize,
  KanbanCard_Serialize,
  KanbanCardDetail_Serialize,
  LineView,
  MailAccountView_Serialize,
  Mailbox,
  MailFolderView_Serialize,
  MailRuleForm,
  MailRuleView,
  MailUnread_Serialize,
  MailView_Serialize,
  NotificationSettings_Serialize,
  OrbitUser_Serialize,
  Priority,
  ProviderView_Serialize,
  PullReviewView_Serialize,
  RefsView_Serialize,
  RepoEntry,
  Skill,
  StatusView_Serialize,
  SyncStatus_Serialize,
  Tag,
  TaskStatus,
  TelegramChat_Serialize,
  TelegramMessage_Serialize,
  ThreadView,
  Vault,
  WhatsAppChat_Serialize,
  WhatsAppMessage_Serialize,
} from "../src/bindings";
import tauriConfig from "../src-tauri/tauri.conf.json";

/** Read once: the capture script freezes the clock, so every relative time is reproducible. */
const NOW = Date.now();
const MINUTE = 60_000;
const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString();

/** A local time `days` from today (negative: past), as a Date. */
function dayAt(days: number, hour: number, minute = 0): Date {
  const today = new Date(NOW);
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, hour, minute);
}

const localDay = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** Mentions only match lowercase UUIDs, so every block id is one. */
const uuid = (n: number): string => `5e1d0c2a-7b3f-4c1e-9a6d-${n.toString(16).padStart(12, "0")}`;

const ME = { name: "Alex Morgan", email: "alex@example.com" };

const TAGS: Record<string, Tag> = {
  launch: { id: uuid(901), name: "launch", color: "#5b8def" },
  marketing: { id: uuid(902), name: "marketing", color: "#e46fb0" },
  bug: { id: uuid(903), name: "bug", color: "#e66b5b" },
  backend: { id: uuid(904), name: "backend", color: "#3db5c7" },
  design: { id: uuid(905), name: "design", color: "#a77cf0" },
};

interface DemoBlock {
  block: Block_Serialize;
  status: TaskStatus | null;
  priority: Priority | null;
  due: string | null;
  tags: Tag[];
  assignees: string[];
  favorite: boolean;
  in_vault: boolean;
  unread: boolean;
}

const blocks: DemoBlock[] = [];

function addBlock(
  n: number,
  kind: BlockKind,
  title: string,
  minutesAgo: number,
  extra: Partial<Omit<DemoBlock, "block">> = {},
): string {
  const id = uuid(n);
  blocks.push({
    block: {
      id,
      kind,
      title,
      created_at: ago(minutesAgo + 60 * 24 * 6),
      updated_at: ago(minutesAgo),
      archived_at: null,
      done_at: extra.status === "done" ? ago(minutesAgo) : null,
    },
    status: null,
    priority: null,
    due: null,
    tags: [],
    assignees: [],
    favorite: false,
    in_vault: false,
    unread: false,
    ...extra,
  });
  return id;
}

const due = (days: number): string => localDay(dayAt(days, 12));

const PLAN = addBlock(1, "doc", "Lumen 2.0 launch plan", 2, { unread: true });
const SYNC_NOTES = addBlock(2, "doc", "Weekly sync — notes", 95);
const RESEARCH = addBlock(3, "doc", "Onboarding research summary", 60 * 20);
const PRICING_COPY = addBlock(4, "doc", "Pricing page copy", 60 * 26, { unread: true });
const ROADMAP = addBlock(5, "doc", "Q1 roadmap", 60 * 50, { in_vault: true });
addBlock(6, "doc", "Support playbook", 60 * 74, { in_vault: true });
const READING_TRACKER = addBlock(7, "doc", "Reading tracker", 60 * 80, { in_vault: true });

const PRICING_TASK = addBlock(10, "task", "Finalize pricing tiers", 18, {
  status: "in_progress",
  priority: "high",
  due: due(0),
  tags: [TAGS.launch as Tag],
  assignees: ["Maya Chen", "Sam Okafor"],
  unread: true,
});
const DEMO_VIDEO = addBlock(11, "task", "Record product demo video", 140, {
  status: "todo",
  priority: "medium",
  due: due(2),
  tags: [TAGS.marketing as Tag],
  assignees: ["Priya Raman"],
});
const RENAME_BUG = addBlock(12, "task", "Fix sync conflict on rename", 35, {
  status: "in_progress",
  priority: "urgent",
  tags: [TAGS.bug as Tag, TAGS.backend as Tag],
  assignees: ["Sam Okafor"],
  unread: true,
});
const RELEASE_NOTES = addBlock(13, "task", "Write release notes", 60 * 3, {
  status: "todo",
  priority: "medium",
  due: due(3),
  tags: [TAGS.launch as Tag],
});
addBlock(14, "task", "Refresh landing page screenshots", 60 * 22, {
  status: "todo",
  priority: "low",
  due: due(-1),
  tags: [TAGS.marketing as Tag],
});
addBlock(15, "task", "Review onboarding emails", 60 * 28, {
  status: "done",
  priority: "medium",
  tags: [TAGS.design as Tag],
});
addBlock(16, "task", "Set up status page", 60 * 30, {
  status: "todo",
  priority: "medium",
  due: due(5),
  tags: [TAGS.backend as Tag],
});
addBlock(17, "task", "Migrate analytics to new events", 60 * 5, {
  status: "in_progress",
  priority: "medium",
  tags: [TAGS.backend as Tag],
});
addBlock(18, "task", "Draft press kit", 60 * 47, {
  status: "done",
  priority: "low",
  tags: [TAGS.marketing as Tag],
});
addBlock(19, "task", "Accessibility audit of Settings", 60 * 8, {
  status: "todo",
  priority: "high",
  due: due(1),
  tags: [TAGS.design as Tag],
  assignees: ["Maya Chen"],
});
addBlock(21, "task", "Translate the help center", 60 * 90, {
  status: "cancelled",
  priority: "low",
});
addBlock(20, "task", "Book a room for the launch meetup", 60 * 70, {
  status: "done",
  priority: "low",
});

const LAUNCH_THREAD = addBlock(30, "mail_thread", "Re: Launch date for Lumen 2.0", 12, {
  unread: true,
});
addBlock(31, "mail_thread", "Design review: onboarding flow", 75, { unread: true });
addBlock(32, "mail_thread", "Beta feedback: offline mode", 60 * 4);
addBlock(33, "mail_thread", "Podcast interview request", 60 * 19);
addBlock(34, "mail_thread", "Contract renewal for Q1", 60 * 27);

const LAUNCH_CHAT = addBlock(40, "agent_chat", "Plan the launch week", 8, { unread: true });
addBlock(41, "agent_chat", "Summarize beta feedback", 60 * 6);
addBlock(43, "agent_chat", "Draft the Fernway follow-up", 60 * 22);
addBlock(44, "agent_chat", "Compare pricing tiers", 60 * 24 * 3);
addBlock(45, "agent_chat", "Release notes for 1.9", 60 * 24 * 12);

const PRIYA = addBlock(50, "person", "Priya Shah", 60 * 30);
addBlock(51, "person", "Daniel Okafor", 60 * 80);

const byId = (id: string): DemoBlock | undefined => blocks.find((entry) => entry.block.id === id);
const sorted = (): DemoBlock[] =>
  [...blocks].sort((a, b) => b.block.updated_at.localeCompare(a.block.updated_at));
const summaryOf = (entry: DemoBlock): BlockSummary_Serialize => ({
  block: entry.block,
  status: entry.status,
  priority: entry.priority,
  due: entry.due,
  remind_at: null,
  tags: entry.tags,
  assignees: entry.assignees,
  favorite: entry.favorite,
  in_vault: entry.in_vault,
});
const link = (id: string): string => `[${byId(id)?.block.title ?? ""}](orbit://block/${id})`;

const DOCS: Record<string, string> = {
  [PLAN]: `Ship Lumen 2.0 to every workspace in one go, with docs, pricing and support ready on day one. Owner: ${link(PRIYA)}.

## Milestones

- [x] Scope frozen at the ${link(SYNC_NOTES)}
- [ ] Pricing locked: ${link(PRICING_TASK)}
- [ ] ${link(RENAME_BUG)} before the beta closes
- [ ] ${link(RELEASE_NOTES)} and ${link(DEMO_VIDEO)}

## Risks

- **Support load on day one**: two people on the inbox, saved replies ready.
- **Legacy plan confusion**: email existing customers a week ahead.

## Open questions

> Do we keep the legacy plan for existing customers? Thread: ${link(LAUNCH_THREAD)}

Research backing the new onboarding: ${link(RESEARCH)}.`,
  [SYNC_NOTES]: `Attendees: Priya, Daniel, Mei, Alex.

- Scope for ${link(PLAN)} is frozen.
- ${link(RENAME_BUG)} stays the top bug.`,
  [RESEARCH]: `Twelve interviews, three patterns. People want their first doc to exist before they sign up.`,
  [PRICING_COPY]: `Three tiers: Solo, Team, Business. Lead with the free trial.`,
  [READING_TRACKER]: `Books for the team shelf, by status.

\`\`\`base
filters:
  and:
    - file.inFolder("Reading")
    - file.ext == "md"
properties:
  file.name:
    displayName: Book
  note.author:
    displayName: Author
  note.rating:
    displayName: Rating
views:
  - type: table
    name: Shelf
    groupBy:
      property: status
      direction: ASC
    order:
      - file.name
      - author
      - rating
      - started
    columnSize:
      file.name: 260
      note.author: 180
\`\`\`

Ask in #reading before buying a copy.`,
  [ROADMAP]: `Offline mode, shared inboxes, calendar scheduling links. The ==offline mode== ships first, <span style="color: var(--color-green)">on track</span>.

> [!tip] Scope
> Each item needs a *design doc* and a ~~date~~ owner before it starts.

## Order

| Item | Quarter | Effort |
| :--- | :---: | ---: |
| Offline mode | Q1 | 8 |
| Shared inboxes | Q2 | 5 |

- [x] Survey the sync engine
- [ ] Draft the conflict rules
  - [ ] Review with Priya

Load estimate: $L = n \\cdot r$ requests per second[^1].

\`\`\`ts
const offline = await cache.open("orbit");
\`\`\`

[^1]: Measured on the beta cohort.`,
};

const BACKLINKS: Record<string, Backlink_Serialize[]> = {
  [PLAN]: [
    {
      source: (byId(SYNC_NOTES) as DemoBlock).block,
      context: "Scope for Lumen 2.0 launch plan is frozen.",
    },
    {
      source: (byId(PRICING_TASK) as DemoBlock).block,
      context: "Tiers must match the Lumen 2.0 launch plan before Friday.",
    },
    {
      source: (byId(LAUNCH_CHAT) as DemoBlock).block,
      context: "Read Lumen 2.0 launch plan and this week's calendar.",
    },
  ],
};

const MAIL_ACCOUNT: MailAccountView_Serialize = {
  id: "acct-mail",
  name: ME.name,
  email: ME.email,
  google: true,
  provider: "google",
  has_mail: true,
  avatar: null,
  last_sync_at: ago(1),
  last_error: null,
};

const PERSONAL_MAIL_ACCOUNT: MailAccountView_Serialize = {
  id: "acct-mail-personal",
  name: ME.name,
  email: "alex.morgan@icloud.com",
  google: false,
  provider: "icloud",
  has_mail: true,
  avatar: null,
  last_sync_at: ago(3),
  last_error: null,
};

const DRIVE_ACCOUNTS: DriveAccountView_Serialize[] = [
  {
    account_id: "acct-mail",
    name: ME.name,
    email: ME.email,
    avatar: null,
    enabled: true,
    can_upload: true,
  },
  {
    account_id: "acct-drive-studio",
    name: "Lumen Studio",
    email: "alex@lumen.studio",
    avatar: null,
    enabled: true,
    can_upload: true,
  },
];

const GOOGLE_APPS = "application/vnd.google-apps.";

function driveFile(
  accountId: string,
  id: string,
  name: string,
  mimeType: string,
  minutesAgo: number,
  owner: string,
): DriveFileView_Serialize {
  return {
    account_id: accountId,
    id,
    name,
    mime_type: mimeType,
    modified_at: ago(minutesAgo),
    owner,
    web_link: `https://drive.google.com/file/d/${id}`,
    size: mimeType.startsWith("application/vnd.google-apps")
      ? null
      : String(mimeType === "image/png" ? 2_400_000 : 820_000),
    starred: false,
  };
}

const DRIVE_FILES: DriveFileView_Serialize[] = [
  driveFile("acct-mail", "roadmap", "Lumen roadmap 2027", `${GOOGLE_APPS}document`, 25, ME.name),
  driveFile(
    "acct-drive-studio",
    "pricing",
    "Pricing model",
    `${GOOGLE_APPS}spreadsheet`,
    90,
    "Camille Roy",
  ),
  driveFile(
    "acct-drive-studio",
    "deck",
    "Launch deck",
    `${GOOGLE_APPS}presentation`,
    60 * 5,
    "Camille Roy",
  ),
  driveFile(
    "acct-mail",
    "contract",
    "Studio contract.pdf",
    "application/pdf",
    60 * 26,
    "Jonas Weber",
  ),
  driveFile(
    "acct-drive-studio",
    "brand",
    "Brand assets",
    `${GOOGLE_APPS}folder`,
    60 * 48,
    "Lumen Studio",
  ),
  driveFile("acct-mail", "hero", "Hero shot.png", "image/png", 60 * 100, ME.name),
  driveFile("acct-mail", "palette", "Dune palette", "image/png", 60 * 120, "Mei Lin"),
  driveFile("acct-mail", "notes", "Meeting notes", `${GOOGLE_APPS}document`, 60 * 140, ME.name),
  driveFile(
    "acct-drive-studio",
    "playbook",
    "Support playbook",
    `${GOOGLE_APPS}document`,
    60 * 144,
    "Sofia Alvarez",
  ),
];

const folder = (accountId: string, id: string, name: string) =>
  driveFile(accountId, id, name, `${GOOGLE_APPS}folder`, 60, "Lumen Studio");

/** Subfolders by "account:parent" for the sidebar's tree. */
const DRIVE_SUBFOLDERS: Record<string, DriveFileView_Serialize[]> = {
  "acct-mail:root": [
    folder("acct-mail", "personal", "Personal"),
    folder("acct-mail", "projects", "Projects"),
    folder("acct-mail", "receipts", "Receipts"),
  ],
  "acct-drive-studio:root": [
    folder("acct-drive-studio", "brand", "Brand assets"),
    folder("acct-drive-studio", "clients", "Clients"),
    folder("acct-drive-studio", "marketing", "Marketing"),
  ],
  "acct-drive-studio:brand": [
    folder("acct-drive-studio", "logos", "Logos"),
    folder("acct-drive-studio", "photos", "Photography"),
  ],
};

const DRIVE_TEXT: Record<string, string> = {
  roadmap:
    "Lumen roadmap 2027\n\nQ1: offline sync for every device, conflict-free notes.\nQ2: shared spaces for small teams, with roles.\nQ3: the public API and the first integrations.\n\nOpen questions\n- Pricing for teams above 20 seats\n- Which integrations ship first",
  pricing: "Plan,Seats,Monthly,Yearly\nSolo,1,8,80\nTeam,5,36,360\nStudio,20,120,1200\n",
};

interface DemoThread {
  view: ThreadView;
  messages: MailView_Serialize[];
  accountId: string;
  archived: boolean;
  /** Server name of the user folder holding it, out of the inbox. */
  folder?: string;
}

function thread(
  id: string,
  category: ThreadView["category"],
  from: { name: string; address: string },
  snippet: string,
  bodies: { from?: "me"; minutesAgo: number; body: string; html?: string }[],
  options: {
    unread?: number;
    starred?: boolean;
    labels?: string[];
    attachments?: { name: string; size: number }[];
    account?: MailAccountView_Serialize;
    subject?: string;
    archived?: boolean;
    folder?: string;
  } = {},
): DemoThread {
  const account = options.account ?? MAIL_ACCOUNT;
  const subject = options.subject ?? byId(id)?.block.title ?? "";
  const messages = bodies.map(
    (message, index): MailView_Serialize => ({
      id: `${id}-m${index}`,
      account_id: account.id,
      subject,
      from: message.from === "me" ? { name: ME.name, address: account.email } : from,
      reply_to: [],
      to: message.from === "me" ? [from] : [{ name: ME.name, address: account.email }],
      cc: [],
      sent_at: ago(message.minutesAgo),
      body: message.body,
      html: message.html ?? null,
      attachments: index === 1 ? (options.attachments ?? []) : [],
      truncated: false,
      seen: (options.unread ?? 0) === 0 || index < bodies.length - 1,
      outgoing: message.from === "me",
      draft: false,
      starred: options.starred ?? false,
      labels: options.labels ?? [],
      unsubscribe:
        category === "noise" && message.from !== "me"
          ? { link: `https://${from.address.split("@")[1]}/unsubscribe`, one_click: true }
          : null,
    }),
  );
  return {
    view: {
      id,
      account_id: account.id,
      subject,
      category,
      last_at: ago(bodies.at(-1)?.minutesAgo ?? 0),
      account_email: account.email,
      people: [from.name],
      sender: from.address,
      snippet,
      messages: messages.length,
      unread: options.unread ?? 0,
      starred: options.starred ?? false,
      has_attachments: messages.some((message) => message.attachments.length > 0),
      labels: options.labels ?? [],
      snoozed_until: null,
    },
    messages,
    accountId: account.id,
    archived: options.archived ?? false,
    folder: options.folder,
  };
}

const WEEKLY_REPORT_HTML = `<html><head><style>
.sheet { max-width: 560px; margin: 0 auto; font-family: Helvetica, Arial, sans-serif; color: #1f2937; }
.kpi { font-size: 28px; font-weight: 700; color: #1a56db; }
.muted { color: #6b7280; font-size: 12px; }
</style></head><body style="background:#f3f4f6"><table class="sheet" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="background:#1a56db;color:#ffffff;padding:20px 24px;font-size:18px;font-weight:600">Analytics Weekly</td></tr>
<tr><td style="background:#ffffff;padding:24px">
<img src="https://cdn.example.com/weekly/chart.png" width="512" height="160" alt="Weekly chart">
<table width="100%" cellpadding="8"><tr>
<td><div class="kpi">+8%</div><div class="muted">Active workspaces</div></td>
<td><div class="kpi">1,284</div><div class="muted">Docs created</div></td>
<td><div class="kpi">94%</div><div class="muted">Sync success</div></td>
</tr></table>
<p>Active workspaces grew for the fourth week in a row, driven by teams that turned on offline mode.</p>
<p><a href="https://example.com/reports/weekly" style="color:#1a56db">Open the full report</a></p>
</td></tr>
<tr><td class="muted" style="padding:16px 24px">You get this because you follow workspace metrics. <a href="https://example.com/unsubscribe">Unsubscribe</a></td></tr>
</table></body></html>`;

const LAUNCH_EMAIL = `Hi Alex,

Marketing can be ready for Tuesday if pricing is locked by Friday noon. Two things I still need from you:

1. The final tier names, so the pricing page and the checkout match.
2. A yes or no on keeping the legacy plan for existing customers.

If Tuesday slips, Thursday works too, but not later: the newsletter goes out on Friday.

Thanks,
Priya`;

const RENEWAL_HTML = `<div dir="ltr"><p>Hi Alex,</p><p>The renewal is ready to sign. Same terms, 20 seats.</p><p>Daniel</p></div>
<div class="gmail_quote"><div class="gmail_attr">On Sun, Dec 6, 2026 at 06:24 Alex Morgan &lt;alex@example.com&gt; wrote:<br></div>
<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">Thanks. We need 20 seats instead of 12.</blockquote></div>`;

const CONTRACT_PAGE = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640"><rect width="480" height="640" fill="#fff"/><text x="40" y="80" font-family="Georgia" font-size="28">2. Seats</text><text x="40" y="130" font-family="Georgia" font-size="16">The customer may use up to 12 seats.</text></svg>',
)}`;
/** The invitation in the "Design review" conversation. */
const DEMO_INVITE: InviteView_Serialize = {
  kind: "request",
  state: "current",
  title: "Design review: onboarding flow",
  location: "Room 4, Harbor Street 12",
  start: dayAt(1, 14, 0).toISOString(),
  end: dayAt(1, 15, 0).toISOString(),
  start_date: null,
  end_date: null,
  repeat: null,
  occurrence: false,
  organizer: { name: "Mei Lin", address: "mei@example.com" },
  attendees: [
    {
      email: "mei@example.com",
      name: "Mei Lin",
      response: "accepted",
      organizer: true,
      is_self: false,
    },
    {
      email: MAIL_ACCOUNT.email,
      name: ME.name,
      response: "needsAction",
      organizer: false,
      is_self: true,
    },
    {
      email: "daniel@example.com",
      name: "Daniel Okafor",
      response: "tentative",
      organizer: false,
      is_self: false,
    },
  ],
  guests: 3,
  answer: null,
  can_answer: true,
  clashes: ["Launch rehearsal"],
  unknown_zone: null,
};

const THREADS: DemoThread[] = [
  thread(
    LAUNCH_THREAD,
    "signal",
    { name: "Priya Shah", address: "priya@example.com" },
    "Marketing can be ready for Tuesday if pricing is locked by Friday noon…",
    [
      {
        from: "me",
        minutesAgo: 60 * 3,
        body: "Can we still launch on Tuesday? Engineering is on track.",
      },
      { minutesAgo: 12, body: LAUNCH_EMAIL },
    ],
    {
      unread: 1,
      starred: true,
      labels: ["Launch"],
      attachments: [{ name: "launch-plan-v3.pdf", size: 384 * 1024 }],
    },
  ),
  thread(
    uuid(31),
    "signal",
    { name: "Mei Lin", address: "mei@example.com" },
    "Here are the new onboarding screens. The empty state now shows a sample doc…",
    [
      {
        minutesAgo: 75,
        body: "Here are the new onboarding screens. The empty state now shows a sample doc.",
      },
    ],
    { unread: 1, labels: ["Design"] },
  ),
  thread(
    uuid(32),
    "signal",
    { name: "Sofia Alvarez", address: "sofia@example.org" },
    "Offline mode worked on the train all week. One thing: renaming a doc twice…",
    [
      {
        minutesAgo: 60 * 4,
        body: "Offline mode worked on the train all week. One thing: renaming a doc twice offline made a duplicate.",
      },
    ],
  ),
  thread(
    uuid(33),
    "signal",
    { name: "Jordan Lee", address: "jordan@example.net" },
    "Would you join an episode about keyboard-first tools next month?",
    [{ minutesAgo: 60 * 19, body: "Would you join an episode about keyboard-first tools?" }],
  ),
  thread(
    uuid(34),
    "signal",
    { name: "Daniel Okafor", address: "daniel@example.com" },
    "The renewal is ready to sign. Same terms, seats go from 12 to 20.",
    [
      { from: "me", minutesAgo: 60 * 75, body: "Our contract ends in January. Can we renew it?" },
      { minutesAgo: 60 * 73, body: "Sure. I scanned the current one, see the seats on page 2." },
      { from: "me", minutesAgo: 60 * 52, body: "Thanks. We need 20 seats instead of 12." },
      {
        minutesAgo: 60 * 50,
        body: "20 seats is fine.\n\nOn Sun, Dec 6, 2026 at 06:24, Alex Morgan wrote:\n> Thanks. We need 20 seats instead of 12.",
      },
      {
        minutesAgo: 60 * 27,
        body: "The renewal is ready to sign. Same terms, 20 seats.",
        html: RENEWAL_HTML,
      },
    ],
    { attachments: [{ name: "contract-page-2.png", size: 212 * 1024 }] },
  ),
  thread(
    uuid(35),
    "noise",
    { name: "Analytics Weekly", address: "digest@example.com" },
    "Your weekly report: active workspaces up 8%.",
    [{ minutesAgo: 60 * 30, body: "Active workspaces up 8%.", html: WEEKLY_REPORT_HTML }],
  ),
  thread(
    uuid(36),
    "signal",
    { name: "Sam Rivera", address: "sam@example.org" },
    "Are you free for dinner on Saturday? We could try the new place by the lake.",
    [{ minutesAgo: 50, body: "Are you free for dinner on Saturday?" }],
    { unread: 1, account: PERSONAL_MAIL_ACCOUNT, subject: "Dinner on Saturday?" },
  ),
  thread(
    uuid(37),
    "signal",
    { name: "Nora Berg", address: "nora@example.net" },
    "Photos from the hike are in the shared album.",
    [
      { from: "me", minutesAgo: 60 * 9, body: "Could you share the photos from the hike?" },
      { minutesAgo: 60 * 8, body: "Photos from the hike are in the shared album." },
    ],
    { account: PERSONAL_MAIL_ACCOUNT, subject: "Hike photos" },
  ),
  thread(
    uuid(38),
    "noise",
    { name: "Harbor Books", address: "news@example.com" },
    "Three new titles from authors you follow.",
    [{ minutesAgo: 60 * 22, body: "Three new titles from authors you follow." }],
    { unread: 1, account: PERSONAL_MAIL_ACCOUNT, subject: "New this week" },
  ),
  thread(
    uuid(39),
    "signal",
    { name: "Accounts payable", address: "billing@example.com" },
    "Invoice 1042 is paid. Thank you!",
    [{ minutesAgo: 60 * 50, body: "Invoice 1042 is paid. Thank you!" }],
    { archived: true, subject: "Invoice 1042 paid" },
  ),
  thread(
    uuid(960),
    "signal",
    { name: "Lena Fischer", address: "lena@example.com" },
    "Attached is the signed statement of work for the Q1 rollout.",
    [{ minutesAgo: 60 * 6, body: "Attached is the signed statement of work for the Q1 rollout." }],
    { unread: 1, folder: "Clients", subject: "Signed SOW for Q1" },
  ),
  thread(
    uuid(961),
    "noise",
    { name: "Northwind Air", address: "trips@example.com" },
    "Your booking to Lisbon is confirmed: seat 14A, 18 March.",
    [{ minutesAgo: 60 * 70, body: "Your booking to Lisbon is confirmed: seat 14A, 18 March." }],
    { folder: "Travel/2026", subject: "Booking confirmed: Lisbon" },
  ),
  thread(
    uuid(962),
    "signal",
    { name: "Theo Martin", address: "theo@example.net" },
    "Pushed the sidebar branch, folders now fold with the arrow keys.",
    [
      {
        minutesAgo: 60 * 2,
        body: "Pushed the sidebar branch, folders now fold with the arrow keys.",
      },
    ],
    {
      unread: 2,
      account: PERSONAL_MAIL_ACCOUNT,
      folder: "Projects/Orbit",
      subject: "Sidebar branch",
    },
  ),
];

function demoFolder(
  account: MailAccountView_Serialize,
  name: string,
  role: MailFolderView_Serialize["role"] = null,
  selectable = true,
): MailFolderView_Serialize {
  return { account_id: account.id, name, display: name, delimiter: "/", role, selectable };
}

const MAIL_FOLDERS: MailFolderView_Serialize[] = [
  demoFolder(MAIL_ACCOUNT, "INBOX", "inbox"),
  demoFolder(MAIL_ACCOUNT, "[Gmail]", null, false),
  demoFolder(MAIL_ACCOUNT, "[Gmail]/All Mail", "archive"),
  demoFolder(MAIL_ACCOUNT, "[Gmail]/Drafts", "drafts"),
  demoFolder(MAIL_ACCOUNT, "[Gmail]/Sent Mail", "sent"),
  demoFolder(MAIL_ACCOUNT, "[Gmail]/Spam", "spam"),
  demoFolder(MAIL_ACCOUNT, "[Gmail]/Trash", "trash"),
  demoFolder(MAIL_ACCOUNT, "Clients"),
  demoFolder(MAIL_ACCOUNT, "Receipts"),
  demoFolder(MAIL_ACCOUNT, "Travel"),
  demoFolder(MAIL_ACCOUNT, "Travel/2026"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "INBOX", "inbox"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Archive", "archive"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Drafts", "drafts"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Sent Messages", "sent"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Junk", "spam"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Deleted Messages", "trash"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Newsletters"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Projects"),
  demoFolder(PERSONAL_MAIL_ACCOUNT, "Projects/Orbit"),
];

const demoRule = (id: number, rule: Partial<MailRuleForm>, broken = false): MailRuleView => ({
  id: uuid(id),
  broken,
  rule: {
    enabled: true,
    account_id: MAIL_ACCOUNT.id,
    sender: "",
    recipient: "",
    subject: "",
    has_attachment: false,
    archive: false,
    folder: null,
    mark_read: false,
    star: false,
    category: null,
    ...rule,
  },
});

const MAIL_RULES: MailRuleView[] = [
  demoRule(990, { sender: "shop.example.com", folder: "Receipts", mark_read: true }),
  demoRule(991, { subject: "Contract", has_attachment: true, star: true, category: "signal" }),
  demoRule(992, { sender: "news.example.com", account_id: null, archive: true, enabled: false }),
  demoRule(993, { recipient: "team@example.com", folder: "Old projects" }, true),
];

function inMailbox(entry: DemoThread, mailbox: Mailbox, folder: unknown): boolean {
  const inInbox = !entry.archived && !entry.folder;
  switch (mailbox) {
    case "inbox":
      return inInbox;
    case "signal":
    case "noise":
      return inInbox && entry.view.category === mailbox;
    case "archive":
      return entry.archived;
    case "sent":
      return entry.messages.some((message) => message.outgoing);
    case "folder":
      return entry.folder === folder;
    case "starred":
      return entry.view.starred;
    default:
      return false;
  }
}

function unreadCounts(): MailUnread_Serialize[] {
  const counts = new Map<string, MailUnread_Serialize>();
  for (const entry of THREADS.filter((candidate) => candidate.view.unread > 0)) {
    const folder = entry.folder ?? (entry.archived ? "Archive" : "INBOX");
    const role = entry.folder ? null : entry.archived ? "archive" : "inbox";
    const category = role === "inbox" ? entry.view.category : null;
    const key = `${entry.accountId}:${folder}:${category}`;
    const count = counts.get(key) ?? {
      account_id: entry.accountId,
      folder,
      role,
      category,
      unread: 0,
    };
    counts.set(key, { ...count, unread: count.unread + 1 });
  }
  return [...counts.values()];
}

const CALENDAR_ACCOUNT: CalendarAccountView_Serialize = {
  account_id: MAIL_ACCOUNT.id,
  name: ME.name,
  email: ME.email,
  avatar: null,
  provider: "google",
  enabled: true,
  error: null,
};

const ICLOUD_ACCOUNT: CalendarAccountView_Serialize = {
  account_id: uuid(950),
  name: ME.name,
  email: "alex.morgan@icloud.com",
  avatar: null,
  provider: "icloud",
  enabled: true,
  error: null,
};

const CALENDARS: CalendarView_Serialize[] = [
  {
    id: "cal-me",
    account_id: MAIL_ACCOUNT.id,
    name: ME.name,
    color: "#5b8def",
    primary: true,
    writable: true,
    selected: true,
    google: true,
    microsoft: false,
    teams: false,
  },
  {
    id: "cal-team",
    account_id: MAIL_ACCOUNT.id,
    name: "Team Lumen",
    color: "#3fb27f",
    primary: false,
    writable: true,
    selected: true,
    google: true,
    microsoft: false,
    teams: false,
  },
  {
    id: "cal-personal",
    account_id: ICLOUD_ACCOUNT.account_id,
    name: "Personal",
    color: "#e46fb0",
    primary: true,
    writable: true,
    selected: true,
    google: false,
    microsoft: false,
    teams: false,
  },
  {
    id: "cal-family",
    account_id: ICLOUD_ACCOUNT.account_id,
    name: "Family",
    color: "#f5a524",
    primary: false,
    writable: true,
    selected: false,
    google: false,
    microsoft: false,
    teams: false,
  },
];

/** Monday of this week, as a day offset from today. */
const mondayOffset = (): number => -((new Date(NOW).getDay() + 6) % 7);

function event(
  id: string,
  title: string,
  weekday: number,
  start: [number, number],
  end: [number, number],
  options: Partial<EventView_Serialize> & { team?: boolean; personal?: boolean } = {},
): EventView_Serialize {
  const { team, personal, ...rest } = options;
  const calendar = (
    personal ? CALENDARS[2] : team ? CALENDARS[1] : CALENDARS[0]
  ) as CalendarView_Serialize;
  const day = mondayOffset() + weekday;
  return {
    calendar_id: calendar.id,
    calendar_name: calendar.name,
    color: calendar.color,
    account_id: calendar.account_id,
    id,
    title,
    description: null,
    location: null,
    start: dayAt(day, start[0], start[1]).toISOString(),
    end: dayAt(day, end[0], end[1]).toISOString(),
    all_day: false,
    start_date: null,
    end_date: null,
    link: null,
    editable: true,
    declined: false,
    recurring: false,
    series_id: null,
    response: null,
    attendees: [],
    meet: null,
    reminders: null,
    busy: true,
    color_id: null,
    private: false,
    repeat: null,
    google: true,
    microsoft: false,
    can_respond: true,
    ...rest,
  };
}

const guests = (...names: string[]) =>
  names.map((name) => ({
    email: `${name.split(" ")[0]?.toLowerCase()}@example.com`,
    name,
    response: "accepted",
    organizer: false,
    is_self: false,
  }));

const EVENTS: EventView_Serialize[] = [
  ...[0, 1, 2, 3, 4].map((weekday) =>
    event(`standup-${weekday}`, "Standup", weekday, [9, 30], [9, 45], {
      team: true,
      recurring: true,
      series_id: "standup",
    }),
  ),
  event("design-review", "Design review: onboarding", 0, [14, 0], [15, 0], {
    team: true,
    attendees: guests("Mei Lin", "Priya Shah"),
  }),
  event("pricing", "Pricing workshop", 1, [11, 0], [12, 30], {
    location: "Room 3",
    meet: "https://meet.example.com/pricing-workshop",
    attendees: guests("Priya Shah", "Daniel Okafor"),
  }),
  event("lunch-priya", "Lunch with Priya", 1, [13, 0], [14, 0], {
    location: "Café Lune",
    personal: true,
  }),
  event("one-on-one", "1:1 with Priya", 1, [16, 0], [17, 0], {
    team: true,
    meet: "https://meet.example.com/one-on-one",
  }),
  event("lunch", "Lunch with Jordan", 2, [12, 30], [13, 30], { location: "Northside Deli" }),
  event("rehearsal", "Launch rehearsal", 2, [15, 0], [16, 30], {
    team: true,
    meet: "https://lumen.zoom.us/j/123456789",
    description: "Walk through the launch checklist end to end.",
    attendees: guests("Priya Shah", "Daniel Okafor", "Mei Lin", "Sofia Alvarez"),
  }),
  event("customer-call", "Customer call: Fernway", 3, [10, 0], [11, 0], {
    attendees: guests("Sofia Alvarez"),
    editable: false,
    response: "needsAction",
  }),
  event("podcast", "Podcast recording", 3, [14, 0], [15, 0], { location: "Studio B" }),
  event("dentist", "Dentist", 0, [8, 0], [9, 0], { personal: true, google: false }),
  event("climbing", "Climbing with Sam", 4, [12, 30], [13, 30], { personal: true, google: false }),
  event("demo", "Sprint demo", 4, [11, 0], [12, 0], { team: true }),
  event("retro", "Team retro", 4, [16, 0], [17, 0], { team: true }),
  ...[
    ["launch-week", "Launch week"],
    ["priya-ooo", "Daniel OOO"],
  ].map(([id, title]) => ({
    ...event(id ?? "", title ?? "", 1, [0, 0], [0, 0], { team: true }),
    all_day: true,
    start: null,
    end: null,
    start_date: localDay(dayAt(mondayOffset() + 1, 12)),
    end_date: localDay(dayAt(mondayOffset() + 2, 12)),
  })),
  {
    ...event("freeze", "Release freeze", 3, [0, 0], [0, 0], { team: true }),
    all_day: true,
    start: null,
    end: null,
    start_date: localDay(dayAt(mondayOffset() + 3, 12)),
    end_date: localDay(dayAt(mondayOffset() + 4, 12)),
  },
];

const REPO = "/Users/alex/Code/lumen";
const REPOS: RepoEntry[] = [
  { path: REPO, name: "lumen" },
  { path: "/Users/alex/Code/lumen-docs", name: "lumen-docs" },
  { path: "/Users/alex/Code/design-tokens", name: "design-tokens" },
  { path: "ssh://dev@devbox/srv/orbit-dayz", name: "orbit-dayz · devbox" },
];

/** Kept out of `blocks`: the other shots must not change. */
const CODE_BLOCK: Block_Serialize = {
  id: uuid(42),
  kind: "code_session",
  title: "Fix the sync conflict on rename",
  created_at: ago(40),
  updated_at: ago(3),
  archived_at: null,
  done_at: null,
};

const CODE_AGENTS: CodeAgentView_Serialize[] = [
  { agent: "claude", path: "/opt/homebrew/bin/claude", custom: null },
  { agent: "codex", path: null, custom: null },
  { agent: "opencode", path: "/opt/homebrew/bin/opencode", custom: null },
];

const CODE_SESSION: CodeSessionView_Serialize = {
  id: CODE_BLOCK.id,
  title: CODE_BLOCK.title,
  agent: "claude",
  mode: "accept_edits",
  repo: REPO,
  folder: `${REPO}-orbit/fix-sync-conflict-on-rename-3f9a1c`,
  branch: "orbit/fix-sync-conflict-on-rename-3f9a1c",
  items: [
    {
      type: "user",
      text: "Renaming a doc twice offline creates a duplicate. Find the cause and fix it, with a test.",
    },
    {
      type: "text",
      text: "I'll look at how renames are queued while offline.",
    },
    {
      type: "tool",
      id: "t1",
      name: "Grep",
      input: '{\n  "pattern": "resolveRename"\n}',
      output: "src/sync/queue.ts:42\nsrc/sync/rename.ts:7",
      error: false,
    },
    {
      type: "tool",
      id: "t2",
      name: "Edit",
      input: '{\n  "file_path": "src/sync/rename.ts"\n}',
      output: "The file was updated.",
      error: false,
    },
    { type: "file_edit", path: "src/sync/rename.ts" },
    { type: "file_edit", path: "src/sync/rename.test.ts" },
    {
      type: "text",
      text: "The second rename was queued as a new item instead of replacing the first. It now replaces it; a test covers two offline renames. Running the tests next.",
    },
  ],
  running: true,
  pending: [
    { id: "code-call-1", name: "Bash", input: "pnpm test src/sync", target: null, before: null },
  ],
  orchestrator_id: null,
};

const STATUS: StatusView_Serialize = {
  branch: "feat/offline-sync",
  upstream: "origin/feat/offline-sync",
  ahead: 2,
  behind: 0,
  operation: null,
  files: [
    {
      path: "src/sync/queue.ts",
      original: null,
      staged: "modified",
      unstaged: null,
      untracked: false,
      conflicted: false,
    },
    {
      path: "src/sync/conflicts.ts",
      original: null,
      staged: null,
      unstaged: "modified",
      untracked: false,
      conflicted: false,
    },
    {
      path: "src/sync/conflicts.test.ts",
      original: null,
      staged: null,
      unstaged: null,
      untracked: true,
      conflicted: false,
    },
    {
      path: "docs/offline.md",
      original: null,
      staged: null,
      unstaged: "modified",
      untracked: false,
      conflicted: false,
    },
  ] satisfies FileView_Serialize[],
};

/** Diff lines with their running line counters, from where the hunk starts on each side. */
const numbered = (
  oldStart: number,
  newStart: number,
  lines: { kind: string; text: string }[],
): LineView[] => {
  let [oldLine, newLine] = [oldStart, newStart];
  return lines.map((line) => {
    const view = { ...line, old_line: oldLine, new_line: newLine };
    if (line.kind !== "added") oldLine += 1;
    if (line.kind !== "removed") newLine += 1;
    return view;
  });
};

const QUEUE_DIFF: DiffView_Serialize = {
  path: "src/sync/queue.ts",
  old_path: null,
  binary: false,
  hunks: [
    {
      range: "-18,14 +18,24",
      section: "export class SyncQueue {",
      signature: "demo-1",
      lines: numbered(18, 18, [
        { kind: "context", text: "  async flush(): Promise<void> {" },
        { kind: "removed", text: "    const batch = await this.store.pending(BATCH_SIZE);" },
        { kind: "added", text: "    const batch = await this.store.pending(this.batchSize);" },
        { kind: "context", text: "    if (batch.length === 0) return;" },
        { kind: "removed", text: "    await this.client.push(batch);" },
        { kind: "removed", text: "    await this.store.markSent(batch);" },
        { kind: "added", text: "    try {" },
        { kind: "added", text: "      await this.client.push(batch);" },
        { kind: "added", text: "      await this.store.markSent(batch);" },
        { kind: "added", text: "      this.attempts = 0;" },
        { kind: "added", text: "    } catch (error) {" },
        { kind: "added", text: "      if (!isRetryable(error)) throw error;" },
        { kind: "added", text: "      this.attempts += 1;" },
        { kind: "added", text: "      this.schedule(backoff(this.attempts));" },
        { kind: "added", text: "    }" },
        { kind: "context", text: "  }" },
        { kind: "context", text: "" },
        { kind: "context", text: "  private schedule(delayMs: number): void {" },
        { kind: "removed", text: "    setTimeout(() => this.flush(), 1000);" },
        { kind: "added", text: "    clearTimeout(this.timer);" },
        { kind: "added", text: "    this.timer = setTimeout(() => void this.flush(), delayMs);" },
        { kind: "context", text: "  }" },
      ]),
    },
    {
      range: "-61,6 +71,11",
      section: "",
      signature: "demo-2",
      lines: numbered(61, 71, [
        { kind: "context", text: "" },
        { kind: "added", text: "/** 1 s, 2 s, 4 s… capped at one minute, with jitter. */" },
        { kind: "added", text: "export function backoff(attempt: number): number {" },
        { kind: "added", text: "  const base = Math.min(60_000, 1000 * 2 ** (attempt - 1));" },
        { kind: "added", text: "  return base / 2 + Math.random() * (base / 2);" },
        { kind: "added", text: "}" },
      ]),
    },
  ],
};

const plainDiff = (path: string, lines: string[]): DiffView_Serialize => ({
  path,
  old_path: null,
  binary: false,
  hunks: [
    {
      range: `-1,${lines.length} +1,${lines.length + 1}`,
      section: "",
      signature: `demo-${path}`,
      lines: numbered(1, 1, [
        ...lines.map((text) => ({ kind: "context", text })),
        { kind: "added", text: "// Last writer wins, the other title is kept in history." },
      ]),
    },
  ],
});

interface RawCommit {
  short: string;
  author: string;
  hoursAgo: number;
  subject: string;
  parents: string[];
  refs?: string[];
}

const RAW_COMMITS: RawCommit[] = [
  {
    short: "a41c9e2",
    author: "Alex Morgan",
    hoursAgo: 1,
    subject: "Retry failed pushes with exponential backoff",
    parents: ["9be03f1"],
    refs: ["feat/offline-sync", "origin/feat/offline-sync"],
  },
  {
    short: "9be03f1",
    author: "Alex Morgan",
    hoursAgo: 4,
    subject: "Queue edits while offline",
    parents: ["5d2a7c0"],
  },
  {
    short: "e7f31b8",
    author: "Priya Shah",
    hoursAgo: 6,
    subject: "Bump version to 2.0.0-beta.3",
    parents: ["c19d4a5"],
    refs: ["main", "origin/main", "v2.0.0-beta.3"],
  },
  {
    short: "5d2a7c0",
    author: "Alex Morgan",
    hoursAgo: 22,
    subject: "Persist the sync queue in SQLite",
    parents: ["c19d4a5"],
  },
  {
    short: "c19d4a5",
    author: "Daniel Okafor",
    hoursAgo: 26,
    subject: "Merge pull request #212 from fix/rename-conflict",
    parents: ["0a8e6d3", "f3b7c21"],
  },
  {
    short: "f3b7c21",
    author: "Sofia Alvarez",
    hoursAgo: 30,
    subject: "Resolve rename conflicts by last writer",
    parents: ["7c5e0b9"],
    refs: ["fix/rename-conflict"],
  },
  {
    short: "0a8e6d3",
    author: "Mei Lin",
    hoursAgo: 33,
    subject: "Update onboarding copy",
    parents: ["7c5e0b9"],
  },
  {
    short: "7c5e0b9",
    author: "Priya Shah",
    hoursAgo: 48,
    subject: "Add a flag for pricing page experiments",
    parents: ["2e9f4d6"],
  },
  {
    short: "2e9f4d6",
    author: "Daniel Okafor",
    hoursAgo: 70,
    subject: "Index search in the background",
    parents: ["b8a1c3e"],
  },
  {
    short: "b8a1c3e",
    author: "Priya Shah",
    hoursAgo: 96,
    subject: "Release 1.9.2",
    parents: ["6f0d2b7"],
    refs: ["v1.9.2"],
  },
  {
    short: "6f0d2b7",
    author: "Sofia Alvarez",
    hoursAgo: 120,
    subject: "Fix a crash when a calendar has no color",
    parents: ["1c4e8a9"],
  },
  {
    short: "1c4e8a9",
    author: "Mei Lin",
    hoursAgo: 150,
    subject: "Docs: self-hosting guide",
    parents: ["d2b6f40"],
  },
  {
    short: "d2b6f40",
    author: "Alex Morgan",
    hoursAgo: 190,
    subject: "Spike: offline mode",
    parents: [],
  },
];

/** Lanes for the history graph, newest first, as the backend computes them. */
function layoutGraph(raw: RawCommit[]): CommitView[] {
  let lanes: (string | null)[] = [];
  const free = (list: (string | null)[]) => {
    const index = list.indexOf(null);
    return index === -1 ? list.length : index;
  };
  const rows = raw.map((commit) => {
    let column = lanes.indexOf(commit.short);
    if (column === -1) column = free(lanes);
    const above: [number, number][] = [];
    lanes.forEach((expected, lane) => {
      if (expected === null) return;
      above.push([lane, expected === commit.short ? column : lane]);
    });
    const next = lanes.map((expected) => (expected === commit.short ? null : expected));
    const below: [number, number][] = [];
    const assigned = new Set<number>();
    commit.parents.forEach((parent, index) => {
      const existing = next.indexOf(parent);
      if (existing !== -1) {
        below.push([column, existing]);
        return;
      }
      const lane = index === 0 && next[column] == null ? column : free(next);
      next[lane] = parent;
      assigned.add(lane);
      below.push([column, lane]);
    });
    next.forEach((expected, lane) => {
      if (expected !== null && !assigned.has(lane)) below.push([lane, lane]);
    });
    while (next.length > 0 && next.at(-1) === null) next.pop();
    lanes = next;
    return { commit, column, above, below };
  });
  const width = Math.max(
    1,
    ...rows.flatMap((row) => [row.column + 1, ...row.below.map(([, to]) => to + 1)]),
  );
  return rows.map(({ commit, column, above, below }) => ({
    id: `${commit.short}${"0".repeat(33)}`,
    short: commit.short,
    parents: commit.parents.map((parent) => `${parent}${"0".repeat(33)}`),
    author: commit.author,
    at: Math.round((NOW - commit.hoursAgo * 3_600_000) / 1000),
    subject: commit.subject,
    refs: commit.refs ?? [],
    column,
    above,
    below,
    width,
  }));
}

const COMMITS = layoutGraph(RAW_COMMITS);

const branch = (
  name: string,
  commit: string,
  options: Partial<BranchView_Serialize> = {},
): BranchView_Serialize => ({
  name,
  current: false,
  remote: false,
  upstream: null,
  commit: `${commit}${"0".repeat(33)}`,
  ahead: 0,
  ...options,
});

const REFS: RefsView_Serialize = {
  branches: [
    branch("feat/offline-sync", "a41c9e2", {
      current: true,
      upstream: "origin/feat/offline-sync",
      ahead: 2,
    }),
    branch("main", "e7f31b8", { upstream: "origin/main" }),
    branch("fix/rename-conflict", "f3b7c21", { upstream: "origin/fix/rename-conflict", ahead: 1 }),
    branch("origin/feat/offline-sync", "a41c9e2", { remote: true }),
    branch("origin/main", "e7f31b8", { remote: true }),
  ],
  remotes: ["origin"],
  remote_urls: [{ name: "origin", url: "git@github.com:lumen-app/lumen.git" }],
  forge_repos: ["lumen-app/lumen"],
  tags: [
    { name: "v2.0.0-beta.3", commit: `e7f31b8${"0".repeat(33)}`, message: "Beta 3" },
    { name: "v1.9.2", commit: `b8a1c3e${"0".repeat(33)}`, message: "" },
  ],
  stashes: [
    {
      index: 0,
      commit: `5f2d9a1${"0".repeat(33)}`,
      message: "WIP on feat/offline-sync: jitter experiments",
      at: Math.round(NOW / 1000) - 7200,
    },
  ],
  fetched_at: Math.round(NOW / 1000) - 120,
};

const CHAT: ChatView_Serialize = {
  id: LAUNCH_CHAT,
  title: "Plan the launch week",
  provider: "Anthropic",
  model: "claude-opus-5-5",
  running: false,
  entries: [
    {
      role: "user",
      text: "Plan launch week from my calendar and the launch plan. Add a task for anything missing.",
      tool: null,
      input: null,
      error: false,
      at: 0,
      time: NOW - 8 * MINUTE,
      finished: null,
    },
    ...["Lumen 2.0 launch plan", "Launch deck", "Support rota", "Pricing model"].map((title) => ({
      role: "tool",
      text: JSON.stringify({ id: PLAN, kind: "doc", title, markdown: "…" }),
      tool: "read_block",
      input: `{"id":"${PLAN}"}`,
      error: false,
      at: 1,
      time: NOW - 8 * MINUTE + 4_000,
      finished: NOW - 8 * MINUTE + 5_200,
    })),
    {
      role: "assistant",
      text: "Here is launch week:\n\n• Tue: pricing workshop, then lock the tiers (due today).\n• Wed: launch rehearsal at 15:00 with the whole team.\n• Thu: release freeze; customer call with Fernway.\n• Fri: sprint demo and retro.\n\nThe plan names two people on the support inbox, but nothing prepares their saved replies. I'd add a task for that.",
      tool: null,
      input: null,
      error: false,
      at: 2,
      time: NOW - 8 * MINUTE + 9_000,
      finished: null,
    },
  ],
  orchestrator: null,
  fast: false,
  pending: [
    {
      id: "call-1",
      name: "create_card",
      input: JSON.stringify(
        {
          title: "Prepare saved replies for the beta",
          description: "For the two people on the support inbox.",
          due: due(3),
        },
        null,
        2,
      ),
      target: null,
      before: null,
    },
  ],
};

const SECOND_CHAT: ChatView_Serialize = {
  id: uuid(41),
  title: "Summarize beta feedback",
  provider: "Anthropic",
  model: "claude-opus-5-5",
  running: false,
  orchestrator: null,
  fast: null,
  entries: [
    {
      role: "user",
      text: "Summarize this week's beta feedback.",
      tool: null,
      input: null,
      error: false,
      at: 0,
      time: null,
      finished: null,
    },
    {
      role: "assistant",
      text: "Offline mode is the most praised feature. The one bug: renaming a doc twice offline creates a duplicate.",
      tool: null,
      input: null,
      error: false,
      at: 1,
      time: null,
      finished: null,
    },
  ],
  pending: [],
};

const PROVIDERS: ProviderView_Serialize[] = [
  {
    config: {
      id: "anthropic",
      label: "Anthropic",
      kind: "anthropic",
      base_url: "https://api.anthropic.com",
      model: "claude-opus-5-5",
      reads_mail: true,
      reads_calendar: true,
      reads_messages: true,
    },
    has_key: true,
  },
  {
    config: {
      id: "ollama",
      label: "Ollama",
      kind: "open_ai",
      base_url: "http://localhost:11434/v1",
      model: "llama3.2",
      reads_mail: false,
      reads_calendar: false,
      reads_messages: false,
    },
    has_key: false,
  },
];

const FORGE_ACCOUNTS: ForgeAccountView_Serialize[] = [
  {
    id: "forge-gh",
    kind: "github",
    host: "github.com",
    login: "alex-morgan",
    name: ME.name,
    avatar: null,
    last_sync_at: ago(4),
    last_error: null,
    reconnect: false,
    from_cli: false,
  },
  {
    id: "forge-studio",
    kind: "github",
    host: "github.com",
    login: "lumen-studio",
    name: "Lumen Studio",
    avatar: null,
    last_sync_at: ago(4),
    last_error: null,
    reconnect: false,
    from_cli: true,
  },
];

const forgeItem = (
  number: number,
  repo: string,
  title: string,
  options: Partial<ForgeItemView_Serialize> = {},
): ForgeItemView_Serialize => ({
  block_id: `forge-${repo}-${number}`,
  account_id: "forge-gh",
  account_login: "alex-morgan",
  host: "github.com",
  kind: "pull_request",
  title,
  repo,
  number,
  state: "open",
  url: `https://github.com/${repo}/pull/${number}`,
  author: "sam-lee",
  author_avatar: null,
  involvement: "review_requested",
  ci: "success",
  labels: [],
  updated_at: ago(35),
  additions: null,
  deletions: null,
  in_inbox: true,
  ...options,
});

const FORGE_INBOX: ForgeItemView_Serialize[] = [
  forgeItem(214, "lumen-app/lumen", "Retry queued writes with jittered backoff", {
    labels: ["sync", "offline"],
    ci: "pending",
    additions: 142,
    deletions: 37,
    updated_at: ago(12),
  }),
  forgeItem(41, "lumen-app/design-tokens", "Add the dune palette and amber accent", {
    account_id: "forge-studio",
    account_login: "lumen-studio",
    author: "noor-haddad",
    additions: 38,
    deletions: 12,
    updated_at: ago(140),
  }),
  forgeItem(88, "lumen-app/site", "Pricing copy: three tiers, one ladder", {
    author: "sofia-ortiz",
    ci: "pending",
    additions: 54,
    deletions: 31,
    updated_at: ago(60 * 3),
  }),
  forgeItem(211, "lumen-app/lumen", "Fix sync conflict on rename", {
    author: "priya-raman",
    ci: "failure",
    additions: 88,
    deletions: 20,
    updated_at: ago(60 * 22),
  }),
  forgeItem(208, "lumen-app/lumen", "Settings: keyboard shortcut editor", {
    author: "noor-haddad",
    additions: 240,
    deletions: 18,
    updated_at: ago(60 * 27),
  }),
  forgeItem(97, "lumen-app/site", "Docs: offline mode FAQ", {
    author: "maya-chen",
    additions: 64,
    deletions: 2,
    updated_at: ago(60 * 72),
  }),
  forgeItem(209, "lumen-app/lumen", "Keep both versions when a renamed file conflicts", {
    involvement: "assigned",
    kind: "issue",
    ci: null,
    url: "https://github.com/lumen-app/lumen/issues/209",
    author: "jordan-kim",
    labels: ["bug"],
    updated_at: ago(60 * 5),
  }),
  forgeItem(212, "lumen-app/lumen", "Offline sync: local queue and replay", {
    involvement: "authored",
    author: "alex-morgan",
    state: "draft",
    additions: 610,
    deletions: 4,
    updated_at: ago(60 * 26),
  }),
  forgeItem(18, "lumen-app/lumen-docs", "Document the 2.0 pricing tiers", {
    involvement: "authored",
    account_id: "forge-studio",
    account_login: "lumen-studio",
    author: "alex-morgan",
    ci: "failure",
    additions: 21,
    deletions: 9,
    updated_at: ago(60 * 30),
  }),
  forgeItem(205, "lumen-app/lumen", "Calendar view drops all-day events after DST", {
    involvement: "mentioned",
    kind: "issue",
    ci: null,
    url: "https://github.com/lumen-app/lumen/issues/205",
    author: "camille-roy",
    updated_at: ago(60 * 50),
  }),
];

/** Pull requests waiting for a review, as the feed shows their blocks. */
const FORGE_FEED: FeedItem_Serialize[] = FORGE_INBOX.filter(
  (item) => item.involvement === "review_requested",
)
  .slice(0, 2)
  .map((item) => ({
    summary: {
      block: {
        id: item.block_id,
        kind: "pull_request",
        title: item.title,
        created_at: item.updated_at,
        updated_at: item.updated_at,
        archived_at: null,
        done_at: null,
      },
      status: null,
      priority: null,
      due: null,
      remind_at: null,
      tags: [],
      assignees: [],
      favorite: false,
      in_vault: false,
    },
    unread: true,
  }));

/** The pull request opened in the README shot: its description, reviews and checks. */
const ITEM_DETAIL: ItemDetailView_Serialize = {
  title: "Retry queued writes with jittered backoff",
  state: "open",
  url: "https://github.com/lumen-app/lumen/pull/214",
  author: { login: "sam-lee", avatar: null },
  body: [
    "Queued writes retried on a fixed 5 s timer: after an outage, every device hit the API at once.",
    "",
    "## What changes",
    "",
    "- Retries back off exponentially, from **1 s** up to **5 min**, with full jitter.",
    "- A success resets the timer; a non-retryable error drops the write and tells the user.",
    "- The delay lives in `sync/backoff.ts`, covered by `backoff.test.ts`.",
    "",
    "- [x] Unit tests for the delay curve",
    "- [x] Replay after reconnecting",
    "- [ ] Field test on a flaky network",
    "",
    "Closes #198.",
  ].join("\n"),
  created_at: ago(60 * 28),
  updated_at: ago(12),
  labels: ["sync", "offline"],
  assignees: [{ login: "sam-lee", avatar: null }],
  reviewers: [
    { person: { login: "noor-haddad", avatar: null }, state: "approved" },
    { person: { login: "alex-morgan", avatar: null }, state: "requested" },
  ],
  milestone: "2.0",
  source_branch: "feat/jittered-backoff",
  target_branch: "main",
  commits: 4,
  changed_files: 2,
  timeline: [
    {
      author: { login: "jordan-kim", avatar: null },
      body: "Does the jitter keep **two** devices of the same account apart too? They share a queue.",
      created_at: ago(60 * 20),
      review: null,
      path: null,
      diff_hunk: null,
    },
    {
      author: { login: "sam-lee", avatar: null },
      body: "Yes: each device draws its own delay, so they drift apart after the first retry.",
      created_at: ago(60 * 19),
      review: null,
      path: null,
      diff_hunk: null,
    },
    {
      author: { login: "noor-haddad", avatar: null },
      body: "Push and mark-sent now fail together, so a failed mark retries the whole batch. Good.",
      created_at: ago(50),
      review: null,
      path: QUEUE_DIFF.path,
      diff_hunk: [
        "@@ -18,14 +18,24 @@ export class SyncQueue {",
        "   async flush(): Promise<void> {",
        "-    const batch = await this.store.pending(BATCH_SIZE);",
        "+    const batch = await this.store.pending(this.batchSize);",
        "     if (batch.length === 0) return;",
        "-    await this.client.push(batch);",
        "-    await this.store.markSent(batch);",
        "+    try {",
        "+      await this.client.push(batch);",
      ].join("\n"),
    },
    {
      author: { login: "noor-haddad", avatar: null },
      body: "Clear and well tested. Ship it once CI is green.",
      created_at: ago(40),
      review: "approved",
      path: null,
      diff_hunk: null,
    },
  ],
};

/** A function: `seconds` is declared further down. */
const itemChecks = (): JobView_Serialize[] =>
  (
    [
      ["build", "success", seconds(14), seconds(11)],
      ["lint", "success", seconds(14), seconds(13)],
      ["test (macos)", "running", seconds(9), null],
      ["test (windows)", "pending", null, null],
    ] as const
  ).map(([name, status, started_at, finished_at], index) => ({
    id: index + 1,
    name,
    stage: null,
    status,
    started_at,
    finished_at,
    url: `https://github.com/lumen-app/lumen/runs/${index + 1}`,
  }));

/** The pull request under review in the README shot: two files and a thread. */
const PULL_REVIEW: PullReviewView_Serialize = {
  refs: { base: "9c1e4a7", start: "9c1e4a7", head: "4f2b8d0" },
  files: [
    {
      path: QUEUE_DIFF.path,
      old_path: null,
      status: "modified",
      additions: 17,
      deletions: 4,
      diff: QUEUE_DIFF,
    },
    {
      path: "src/sync/backoff.test.ts",
      old_path: null,
      status: "added",
      additions: 6,
      deletions: 0,
      diff: {
        path: "src/sync/backoff.test.ts",
        old_path: null,
        binary: false,
        hunks: [
          {
            range: "-0,0 +1,6",
            section: "",
            signature: "demo-review",
            lines: numbered(0, 1, [
              { kind: "added", text: 'import { backoff } from "./queue";' },
              { kind: "added", text: "" },
              { kind: "added", text: 'test("caps the wait at one minute", () => {' },
              { kind: "added", text: "  expect(backoff(20)).toBeLessThanOrEqual(60_000);" },
              { kind: "added", text: "  expect(backoff(20)).toBeGreaterThanOrEqual(30_000);" },
              { kind: "added", text: "});" },
            ]),
          },
        ],
      },
    },
  ],
  threads: [
    {
      id: "demo-thread",
      reply_to: "1",
      path: QUEUE_DIFF.path,
      side: "new",
      line: 28,
      start_line: null,
      resolved: false,
      can_resolve: true,
      comments: [
        {
          author: "noor-haddad",
          body: "Should a non-retryable error still reset the timer?",
          created_at: ago(45),
        },
        {
          author: "alex-morgan",
          body: "It throws before scheduling, so the old timer just runs out.",
          created_at: ago(30),
        },
      ],
    },
  ],
};

const VAULTS: Vault[] = [
  { id: "vault-notes", path: "/Users/alex/Notes", name: "Notes", notes: false },
];

const READING_BASE = `filters:
  and:
    - file.inFolder("Reading")
views:
  - type: table
    name: All books
    order:
      - file.name
      - status
      - author
      - rating
      - started
      - tags
      - owned
    sort:
      - property: rating
        direction: DESC
    columnSize:
      file.name: 230
  - type: cards
    name: By status
    order:
      - file.name
      - author
      - rating
      - tags
    groupBy:
      property: status
      direction: ASC
`;

const READING_NOTES: [string, string][] = [
  [
    "The Design of Everyday Things",
    "status: Done\nauthor: Don Norman\nrating: 5\nstarted: 2026-09-02\ntags:\n  - design\nowned: true\n",
  ],
  [
    "Shape Up",
    "status: Reading\nauthor: Ryan Singer\nrating: 4\nstarted: 2026-11-20\ntags:\n  - product\n  - work\nowned: false\n",
  ],
  [
    "Thinking in Systems",
    "status: To read\nauthor: Donella Meadows\ntags:\n  - systems\nowned: true\n",
  ],
  [
    "The Mom Test",
    "status: Done\nauthor: Rob Fitzpatrick\nrating: 4\nstarted: 2026-06-14\ntags:\n  - product\nowned: true\n",
  ],
  [
    "Working in Public",
    "status: Reading\nauthor: Nadia Eghbal\nrating: 3\nstarted: 2026-12-01\ntags:\n  - open source\nowned: false\n",
  ],
  [
    "A Pattern Language",
    "status: To read\nauthor: Christopher Alexander\ntags:\n  - design\n  - architecture\nowned: false\n",
  ],
];

const USER: OrbitUser_Serialize = {
  github_id: 1,
  login: "alex-morgan",
  name: ME.name,
  email: ME.email,
  avatar: null,
};

const VERSION = tauriConfig.version;
const NEXT_VERSION = VERSION.replace(
  /\.(\d+)\.\d+$/,
  (_, minor: string) => `.${Number(minor) + 1}.0`,
);

/** Set by the capture script: "available" offers a newer version, "current" is up to date. */
const updateMode = (): string | null => localStorage.getItem("orbit.demo.update");
const offersUpdate = (): boolean => updateMode() === "available";

const APP_INFO = (): AppInfo => ({
  version: VERSION,
  database_path: "/Users/alex/Library/Application Support/dev.orbit.workspace/orbit.db",
  executable_path: "/Applications/Orbit.app/Contents/MacOS/orbit-desktop",
  updates: updateMode() !== null,
  os: "macos",
  arch: "aarch64",
});

const CONTRIBUTORS: Contributor_Serialize[] = [
  { login: "pepito2t", avatar: null, profile_url: "https://github.com/pepito2t" },
];

const SKILLS: Skill[] = [
  { name: "weekly-review", instructions: "Review my week: open tasks, meetings, unanswered mail." },
];

const NOTIFICATION_SETTINGS: NotificationSettings_Serialize = {
  rules: NOTIFICATION_KINDS.map((kind) => ({
    kind,
    delivery: kind === "mail.other" ? "muted" : "system",
    sound: kind === "calendar.reminder",
  })),
  do_not_disturb: false,
  muted_accounts: [],
  vip: [],
  muted_senders: [],
  badges: {
    mail: "number",
    calendar: "number",
    tasks: "number",
    forges: "number",
    agent: "dot",
  },
  summary_hour: 9,
  paused_until: null,
  quiet_hours: {
    enabled: false,
    from: 20 * 60,
    to: 8 * 60,
    weekends: false,
    allow_vip: true,
    allow_calendar: true,
  },
};

const BADGE_COUNTS: BadgeCounts = {
  mail: 2,
  event_soon: false,
  invitations: 1,
  forges: 2,
  agent_waiting: false,
};

const SYNC_STATUS: SyncStatus_Serialize = {
  url: null,
  last_sync_at: null,
  last_error: null,
  pending: null,
  other_user: null,
};

// Telegram: signed in unless a sign-in shot asks for the signed-out state.
const telegramSignedIn = (): boolean =>
  localStorage.getItem("orbit.demo.telegram") !== "signed-out";
const MAYA_CHAT = 5_550_101;
const TEAM_CHAT = -1_001_234_567;
const seconds = (minutes: number): number => Math.floor((NOW - minutes * MINUTE) / 1000);
/** Media Orbit can save, as both networks report them. */
const DOWNLOADABLE = new Set(["photo", "video", "audio", "voice", "sticker", "file"]);
const telegramMessage = (
  chat: number,
  id: number,
  minutes: number,
  fields: Partial<TelegramMessage_Serialize>,
): TelegramMessage_Serialize => ({
  id,
  chat,
  outgoing: false,
  sender: null,
  text: "",
  media: null,
  reply: null,
  reactions: [],
  voice: null,
  file: fields.media && DOWNLOADABLE.has(fields.media) ? { name: null, size: 240_000 } : null,
  at: seconds(minutes),
  ...fields,
});
/** A voice message's bars, loud and quiet in turn like speech. */
const voiceNote = (length: number) => ({
  seconds: length,
  waveform: Array.from({ length: 64 }, (_, index) =>
    Math.round(15 + 80 * Math.abs(Math.sin(index * 0.7) * Math.sin(index * 0.13 + 0.4))),
  ),
});
const MAYA_MESSAGES: TelegramMessage_Serialize[] = [
  telegramMessage(MAYA_CHAT, 40, 190, {
    text: "Morning! Did the pricing numbers land?",
    sender: "Maya Chen",
  }),
  telegramMessage(MAYA_CHAT, 41, 182, {
    text: "Yes, in the launch plan. Tiers look good.",
    outgoing: true,
    reply: {
      id: 40,
      mine: false,
      sender: "Maya Chen",
      text: "Morning! Did the pricing numbers land?",
      media: null,
    },
    reactions: [{ emoji: "👍", count: 1, mine: false }],
  }),
  telegramMessage(MAYA_CHAT, 42, 181, {
    media: "photo",
    text: "Whiteboard from yesterday",
    outgoing: true,
  }),
  telegramMessage(MAYA_CHAT, 43, 25, { media: "sticker", sender: "Maya Chen" }),
  telegramMessage(MAYA_CHAT, 44, 6, {
    text: "Can you send the deck before the pricing workshop?\nI'd like to read it on the train.",
    sender: "Maya Chen",
  }),
  telegramMessage(MAYA_CHAT, 46, 4, {
    media: "file",
    outgoing: true,
    file: { name: "Pricing deck.pdf", size: 2_480_000 },
  }),
  telegramMessage(MAYA_CHAT, 45, 2, { media: "voice", outgoing: true, voice: voiceNote(23) }),
];
const TELEGRAM_CHATS: TelegramChat_Serialize[] = [
  {
    id: MAYA_CHAT,
    name: "Maya Chen",
    last: MAYA_MESSAGES.at(-1) ?? null,
    unread: 2,
    muted: false,
    photo: null,
    read_outbox: 41,
    presence: { online: false, last_seen: seconds(2) },
    members: null,
    username: "mayachen",
    phone: null,
  },
  {
    id: TEAM_CHAT,
    name: "Lumen team",
    last: telegramMessage(TEAM_CHAT, 310, 14, {
      text: "Build 2.0-rc3 is up, release notes inside",
      sender: "Jonas",
    }),
    unread: 1,
    muted: false,
    photo: null,
    read_outbox: 0,
    presence: null,
    members: 8,
    username: null,
    phone: null,
  },
  {
    id: 5_550_202,
    name: "Sam Okafor",
    last: telegramMessage(5_550_202, 88, 95, { text: "Thanks, merged!", outgoing: true }),
    unread: 0,
    muted: false,
    photo: null,
    read_outbox: 0,
    presence: null,
    members: null,
    username: null,
    phone: null,
  },
  {
    id: -1_009_876_543,
    name: "Climbing crew",
    last: telegramMessage(-1_009_876_543, 512, 140, { media: "sticker", sender: "Lea" }),
    unread: 5,
    muted: true,
    photo: null,
    read_outbox: 0,
    presence: null,
    members: 12,
    username: null,
    phone: null,
  },
  {
    id: 5_550_303,
    name: "Mum",
    last: telegramMessage(5_550_303, 12, 60 * 26, { text: "Dinner on Sunday?" }),
    unread: 0,
    muted: false,
    photo: null,
    read_outbox: 0,
    presence: null,
    members: null,
    username: null,
    phone: "41790000303",
  },
];

// WhatsApp: unlinked, so the other shots keep their rail, unless a shot links it.
const whatsappLinked = (): boolean => localStorage.getItem("orbit.demo.whatsapp") === "linked";
const CLIMB_CHAT = "120363000000000001@g.us";
const whatsappMessage = (
  chat: string,
  id: string,
  minutes: number,
  fields: Partial<WhatsAppMessage_Serialize>,
): WhatsAppMessage_Serialize => ({
  id,
  chat,
  outgoing: false,
  sender: null,
  text: "",
  media: null,
  preview: null,
  reply: null,
  reactions: [],
  thumbnail: null,
  status: fields.outgoing ? "read" : null,
  voice: null,
  file: fields.media && DOWNLOADABLE.has(fields.media) ? { name: null, size: 240_000 } : null,
  at: seconds(minutes),
  ...fields,
});
const CLIMB_MESSAGES: WhatsAppMessage_Serialize[] = [
  whatsappMessage(CLIMB_CHAT, "c1", 60 * 50, {
    text: "Who's in for the crag on Saturday?",
    sender: "Lea",
  }),
  whatsappMessage(CLIMB_CHAT, "c2", 60 * 49 + 50, {
    text: "Me! Forecast says dry until 4pm",
    sender: "Tomas",
  }),
  whatsappMessage(CLIMB_CHAT, "c3", 60 * 49 + 48, { media: "location", sender: "Tomas" }),
  whatsappMessage(CLIMB_CHAT, "c4", 60 * 49, {
    text: "Count me in, I can drive three people.",
    outgoing: true,
    reply: { id: "c1", mine: false, text: "Who's in for the crag on Saturday?", media: null },
    reactions: [
      { emoji: "🙏", count: 2, mine: false },
      { emoji: "👍", count: 1, mine: false },
    ],
  }),
  whatsappMessage(CLIMB_CHAT, "c5", 60 * 26, {
    media: "photo",
    text: "New rope arrived",
    sender: "Lea",
  }),
  whatsappMessage(CLIMB_CHAT, "c5b", 60 * 25 + 59, {
    media: "file",
    sender: "Lea",
    file: { name: "Topo secteur nord.pdf", size: 1_260_000 },
  }),
  whatsappMessage(CLIMB_CHAT, "c6", 60 * 25 + 58, { text: "Shiny", sender: "Lea" }),
  whatsappMessage(CLIMB_CHAT, "c7", 60 * 2, {
    media: "voice",
    sender: "Tomas",
    voice: voiceNote(14),
  }),
  whatsappMessage(CLIMB_CHAT, "c8", 32, {
    text: "Meet at the station at 8:15 then?",
    outgoing: true,
  }),
  whatsappMessage(CLIMB_CHAT, "c9", 31, {
    text: "Perfect. I'll bring the quickdraws and the guidebook.",
    outgoing: true,
    status: "delivered",
  }),
  whatsappMessage(CLIMB_CHAT, "c10", 4, { text: "See you there!", sender: "Lea" }),
];
const WHATSAPP_CHATS: WhatsAppChat_Serialize[] = [
  {
    id: CLIMB_CHAT,
    name: "Climbing Saturday",
    group: true,
    last: CLIMB_MESSAGES.at(-1) ?? null,
    unread: 1,
    muted: false,
    archived: false,
    members: 6,
  },
  {
    id: "41790000001@s.whatsapp.net",
    name: "Nora Weiss",
    group: false,
    last: whatsappMessage("41790000001@s.whatsapp.net", "n1", 48, {
      text: "Got the keys, thanks!",
      outgoing: true,
    }),
    unread: 0,
    muted: false,
    archived: false,
    members: null,
  },
  {
    id: "41790000002@s.whatsapp.net",
    name: "Bakery on Elm Street",
    group: false,
    last: whatsappMessage("41790000002@s.whatsapp.net", "b1", 60 * 5, { media: "photo" }),
    unread: 2,
    muted: false,
    archived: false,
    members: null,
  },
  {
    id: "120363000000000002@g.us",
    name: "Building residents",
    group: true,
    last: whatsappMessage("120363000000000002@g.us", "r1", 60 * 30, {
      text: "The lift is fixed",
      sender: "Ines",
    }),
    unread: 12,
    muted: true,
    archived: false,
    members: 48,
  },
  {
    id: "120363000000000003@g.us",
    name: "Summer trip 2025",
    group: true,
    last: whatsappMessage("120363000000000003@g.us", "t1", 60 * 24 * 2, {
      text: "Found the last photos!",
      sender: "Tomas",
    }),
    unread: 3,
    muted: false,
    archived: true,
    members: 5,
  },
  {
    id: "41790000003@s.whatsapp.net",
    name: "Old landlord",
    group: false,
    last: whatsappMessage("41790000003@s.whatsapp.net", "l1", 60 * 24 * 9, {
      text: "The deposit is on its way",
    }),
    unread: 0,
    muted: false,
    archived: true,
    members: null,
  },
];

// A plain picture for every photo and sticker in the demo chats.
const DEMO_PICTURE = {
  key: "demo.svg",
  mime: "image/svg+xml",
  url: `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#7aa2c8"/><stop offset="1" stop-color="#2f5d50"/></linearGradient></defs><rect width="320" height="200" fill="url(#g)"/></svg>',
  )}`,
};

type Args = Record<string, unknown>;

const listBlocks = (args: Args): Block_Serialize[] =>
  sorted()
    .filter((entry) => entry.block.kind !== "task")
    .filter((entry) => args.kind == null || entry.block.kind === args.kind)
    .slice(0, Number(args.limit ?? 50))
    .map((entry) => entry.block);

const matches = (entry: DemoBlock, query: unknown): boolean =>
  entry.block.title.toLowerCase().includes(String(query ?? "").toLowerCase());

const HANDLERS: Record<string, (args: Args) => unknown> = {
  open_external: () => null,
  startup_error: () => null,
  current_user: () => USER,
  update_profile: (args) => ({ ...USER, ...args }),
  set_locale: () => null,
  read_settings: () => ({ path: "/Users/alex/Orbit/settings.json", text: "{}", created: true }),
  write_settings: () => null,
  write_setting: () => null,
  open_settings_file: () => null,
  import_settings: () => false,
  export_data: () => null,
  import_apple_notes: () => ({
    imported: 412,
    already: 0,
    locked: 3,
    deleted: 8,
    failed: ["Old scans"],
    incomplete: ["Lease 2024", "Boiler manual"],
    cancelled: false,
  }),
  clear_cache: () => null,
  storage_usage: () => [
    { service: "mail", data_bytes: 2_100_000_000, cache_bytes: 38_000_000 },
    { service: "calendar", data_bytes: 24_000_000, cache_bytes: 0 },
    { service: "forges", data_bytes: 61_000_000, cache_bytes: 0 },
    { service: "telegram", data_bytes: 0, cache_bytes: 412_000_000 },
    { service: "whatsapp", data_bytes: 96_000_000, cache_bytes: 188_000_000 },
    { service: "agent", data_bytes: 12_000_000, cache_bytes: 0 },
    { service: "workspace", data_bytes: 140_000_000, cache_bytes: 0 },
  ],
  set_glass: () => null,
  "plugin:window|set_theme": () => null,
  app_info: APP_INFO,
  contributors: () => CONTRIBUTORS,
  "plugin:updater|check": () =>
    offersUpdate()
      ? {
          rid: 1,
          currentVersion: VERSION,
          version: NEXT_VERSION,
          date: new Date(NOW).toISOString(),
          body: "",
          rawJson: {},
        }
      : null,

  list_blocks: (args) => (args.kind === "code_session" ? [CODE_BLOCK] : listBlocks(args)),
  search_blocks: (args) =>
    sorted()
      .filter((entry) => entry.block.kind !== "task" && matches(entry, args.query))
      .slice(0, Number(args.limit ?? 20))
      .map((entry) => entry.block),
  get_block: (args) => byId(String(args.id))?.block ?? null,
  block_summaries: (args) =>
    (args.ids as string[])
      .map(byId)
      .filter((entry): entry is DemoBlock => entry !== undefined)
      .map(summaryOf),
  list_task_summaries: () =>
    sorted()
      .filter((entry) => entry.block.kind === "task")
      .map(summaryOf),
  list_favorites: () => blocks.filter((entry) => entry.favorite).map(summaryOf),
  set_favorite: (args) => {
    const entry = byId(String(args.id));
    if (entry) entry.favorite = Boolean(args.favorite);
    return null;
  },
  set_task_assignees: (args) => {
    const entry = byId(String(args.id));
    if (entry) entry.assignees = args.names as string[];
    return null;
  },
  list_tags: () => Object.values(TAGS),
  home_feed: (args): FeedItem_Serialize[] => {
    const kinds = (args.kinds as BlockKind[] | undefined) ?? [];
    return sorted()
      .filter((entry) => kinds.length === 0 || kinds.includes(entry.block.kind))
      .filter((entry) => entry.block.kind !== "task" && entry.status !== "done")
      .filter((entry) =>
        args.read === "unread" ? entry.unread : args.read === "read" ? !entry.unread : true,
      )
      .map((entry) => ({ summary: summaryOf(entry), unread: entry.unread }))
      .concat(kinds.length === 0 || kinds.includes("pull_request") ? FORGE_FEED : [])
      .sort((a, b) => b.summary.block.updated_at.localeCompare(a.summary.block.updated_at));
  },
  get_doc: (args) => ({
    snapshot: null,
    base_snapshot: null,
    markdown: DOCS[String(args.id)] ?? "",
    vault: null,
    version: null,
    file_edit: null,
  }),
  reveal_doc_source: () => null,
  docs_to_render: () => [],
  save_render: () => null,
  keep_orbit_version: () => null,
  paste_doc_file: (args) => ({
    link: `attachments/${String(args.name)}`,
    name: String(args.name),
    image: true,
  }),
  list_backlinks: (args) => BACKLINKS[String(args.id)] ?? [],
  list_vaults: () => VAULTS,
  vault_watching: () => true,
  ssh_hosts: () => ["dev@lumen-server"],
  test_remote_folder: () => ({
    folder: {
      id: "ssh://dev@lumen-server:2222/srv/orbit-dayz",
      name: "orbit-dayz",
      host: "dev@lumen-server:2222",
      path: "/srv/orbit-dayz",
      repo: "ssh://dev@lumen-server:2222/srv/orbit-dayz",
    },
    key: { path: "~/.ssh/id_ed25519", loaded: true },
  }),
  remote_folders: () => [
    {
      id: "ssh://dev@lumen-server:2222/srv/orbit-dayz",
      name: "orbit-dayz",
      host: "dev@lumen-server:2222",
      path: "/srv/orbit-dayz",
      repo: "ssh://dev@lumen-server:2222/srv/orbit-dayz",
    },
  ],
  vault_trees: () =>
    VAULTS.map((vault) => ({
      vault,
      files: blocks
        .filter((entry) => entry.in_vault)
        .map((entry) => ({
          id: entry.block.id,
          path: `${entry.block.id === ROADMAP ? "Projects/" : ""}${entry.block.title}.md`,
        })),
      folders: ["Archive", "Projects", "Projects/2027"],
      plain_files: ["Reading list.base", "Budget.csv"],
    })),
  create_note_folder: (args) => String(args.name),
  create_note_in_folder: () => ROADMAP,
  rename_note_entry: () => null,
  move_note_entry: () => null,
  trash_note_entry: () => null,
  read_plain_file: (args) => ({
    text: String(args.path).endsWith(".csv") ? BUDGET_CSV : READING_BASE,
    modified_ms: 1,
  }),
  write_plain_file: () => 0,
  create_plain_file: () => "Untitled.base",
  note_rows: () =>
    READING_NOTES.map(([title, properties], index) => ({
      id: `reading-${index}`,
      path: `Reading/${title}.md`,
      properties,
      modified_ms: Date.parse("2026-12-01T09:00:00Z") + index * 3_600_000,
      created_ms: null,
      size: 1200 + index * 90,
    })),
  set_note_properties: () => null,
  create_note_with_properties: () => "reading-new",
  forge_pipelines: () => [],
  notes_folder: () => "/Users/alex/Documents/Orbit",
  move_notes_folder: () => null,
  notes_folder_available: () => true,
  notes_folder_removed: () => false,
  retry_notes_folder: () => true,
  mark_read: () => null,
  // The editor may normalise the doc and save it while a shot is taken (seen on Linux).
  save_doc: () => null,

  notification_settings: () => NOTIFICATION_SETTINGS,
  notify_task_due: () => false,
  badge_counts: () => BADGE_COUNTS,
  set_tray_attention: () => null,
  set_utc_offset: () => null,
  set_task_reminder: () => null,
  notify_due_today: () => false,
  notify_task_reminder: () => false,
  post_notification: () => false,

  mail_accounts: () => [MAIL_ACCOUNT, PERSONAL_MAIL_ACCOUNT],
  mail_threads: (args) =>
    THREADS.filter(
      (entry) =>
        inMailbox(entry, args.mailbox as Mailbox, args.folder) &&
        (args.account == null || entry.accountId === args.account),
    )
      .sort((a, b) => b.view.last_at.localeCompare(a.view.last_at))
      .map((entry) => entry.view),
  search_mail: (args) => {
    // Plain words only: the demo has no index.
    const words = (args.query as string).toLowerCase().split(/\s+/).filter(Boolean);
    return THREADS.filter((entry) => {
      const text = JSON.stringify(entry).toLowerCase();
      return words.every((word) => text.includes(word));
    })
      .sort((a, b) => b.view.last_at.localeCompare(a.view.last_at))
      .map((entry) => entry.view);
  },
  search_mail_server: () => ({ threads: [], more: false, failures: [] }),
  load_older_mail: () => 0,
  unsubscribe_mail: () => null,
  mail_invite: (args) => (args.message === `${uuid(31)}-m0` ? DEMO_INVITE : null),
  answer_mail_invite: () => true,
  mail_unread_counts: unreadCounts,
  mail_digest: () => ({ received: 143, unread: 5, waiting: 2 }),
  mail_held_counts: () => ({ snoozed: 0, drafts: 0 }),
  mail_sender_photos: (args) => (args.emails as string[]).map(() => null),
  mail_folders: () => MAIL_FOLDERS,
  mail_rules: () => MAIL_RULES,
  count_mail_rule_matches: () => 12,
  move_mail_thread: () => null,
  set_mail_thread_seen: () => null,
  send_mail: () => null,
  queue_mail: () => "00000000-0000-7000-8000-000000000001",
  unsend_mail: () => true,
  scheduled_mail: () => [],
  send_scheduled_now: () => true,
  scheduled_mail_files: () => [],
  mail_thread: (args) => THREADS.find((entry) => entry.view.id === args.id)?.messages ?? [],
  load_mail_bodies: (args) => THREADS.find((entry) => entry.view.id === args.id)?.messages ?? [],
  open_mail_thread: () => null,
  download_mail_attachment: () => "/Users/alex/Downloads/launch-plan-v3.pdf",
  open_mail_attachment: () => true,
  preview_mail_attachment: () => CONTRACT_PAGE,
  forward_mail_files: () => [],
  save_mail_draft: () => null,
  mail_draft: () => null,
  discard_mail_draft: () => null,
  mail_contacts: () => [
    { name: "Priya Shah", address: "priya@example.com" },
    { name: "Mei Lin", address: "mei@example.com" },
    { name: "Sofia Alvarez", address: "sofia@example.org" },
  ],
  snooze_mail_thread: () => null,
  google_client_settings: () => ({ client_id: "", has_secret: false, builtin: true }),
  microsoft_client_settings: () => ({ client_id: "", available: true, builtin: true }),
  detect_mail_servers: () => null,

  calendar_accounts: () => [CALENDAR_ACCOUNT, ICLOUD_ACCOUNT],
  calendars: () => CALENDARS,
  set_calendar_shown: () => null,
  show_only_calendar: () => null,
  events: (args) => {
    const from = Date.parse(String(args.from));
    const to = Date.parse(String(args.to));
    return EVENTS.filter((entry) => {
      if (entry.all_day) {
        return (
          (entry.start_date ?? "") < String(args.toDay) &&
          (entry.end_date ?? "") > String(args.fromDay)
        );
      }
      return Date.parse(entry.start ?? "") < to && Date.parse(entry.end ?? "") > from;
    });
  },

  drive_accounts: () => DRIVE_ACCOUNTS,
  drive_files: (args) => ({
    files:
      args.section === "folders"
        ? (DRIVE_SUBFOLDERS[`${args.account}:${args.query}`] ?? [])
        : DRIVE_FILES.filter(
            (file) =>
              (args.account == null || file.account_id === args.account) &&
              (args.section !== "starred" || file.starred),
          ),
    problems: [],
  }),
  drive_quota: () => ({ used: 4_200_000_000, limit: 15_000_000_000 }),
  drive_pick_upload: () => [],
  pick_files: () => [],
  pick_photos: () => [],
  drive_upload: () => null,
  drive_preview: (args) => ({
    text: DRIVE_TEXT[String(args.fileId)] ?? null,
    truncated: false,
    thumbnail: null,
  }),

  forge_accounts: () => FORGE_ACCOUNTS,
  forge_account_repos: () => [
    { repo: "lumen/site", followed: true },
    { repo: "orbit/orbit", followed: true },
    { repo: "lumen/api", followed: false },
  ],
  set_forge_repo_followed: () => null,
  forge_inbox: (args) =>
    FORGE_INBOX.filter((item) => !args.account || item.account_id === args.account),
  forge_repo_items: () => FORGE_INBOX.filter((item) => item.repo === "lumen-app/lumen"),
  keep_forge_item: (args) =>
    FORGE_INBOX.find((item) => item.kind === args.kind && item.number === args.number)?.block_id,
  forge_merge_options: () => ({
    methods: ["squash", "merge"],
    head: "9f2c1a",
    delete_branch: true,
    checking: false,
    blocked: null,
    warning: null,
  }),
  forge_item: (args) => FORGE_INBOX.find((item) => item.block_id === args.id) ?? null,
  forge_review: () => structuredClone(PULL_REVIEW),
  forge_item_detail: () => structuredClone(ITEM_DETAIL),
  forge_item_checks: () => itemChecks(),
  forge_review_reply: () => null,
  forge_review_resolve: () => null,
  forge_review_verdict: () => null,
  forge_rerun_ci: () => 1,
  forge_review_submit: () => ({ sent: 0, summary_sent: true, error: null }),

  git_repos: () => REPOS,
  git_status: () => STATUS,
  git_diff: (args) =>
    args.file === QUEUE_DIFF.path
      ? QUEUE_DIFF
      : plainDiff(String(args.file), [
          "export function resolveRename(local, remote) {",
          "  return remote;",
          "}",
        ]),
  git_line_counts: (args) =>
    args.staged
      ? [{ path: "src/sync/queue.ts", added: 17, removed: 4 }]
      : [
          { path: "src/sync/conflicts.ts", added: 12, removed: 5 },
          { path: "docs/offline.md", added: 8, removed: 2 },
        ],
  git_log: () => COMMITS,
  git_search: (args) =>
    COMMITS.filter((commit) =>
      commit.subject.toLowerCase().includes(String(args.query).toLowerCase()),
    ),
  git_commit_diff: () => [QUEUE_DIFF],
  git_refs: () => REFS,

  ai_providers: () => PROVIDERS,
  agent_skills: () => SKILLS,
  agent_chat: (args) => (args.id === CHAT.id ? CHAT : SECOND_CHAT),
  delete_agent_chat: () => null,
  set_agent_chat_fast: () => null,
  agent_message_counts: () => ({ [LAUNCH_CHAT]: 6, [uuid(41)]: 12, [uuid(43)]: 8, [uuid(44)]: 14 }),
  code_agents: () => CODE_AGENTS,
  choose_code_agent_path: () => false,
  clear_code_agent_path: () => null,
  code_session: () => CODE_SESSION,
  code_children: () => [],

  pick_meeting_notes_folder: () => null,
  calendar_event: (args) => EVENTS.find((entry) => entry.id === args.id) ?? null,
  pending_invitations: () => EVENTS.filter((entry) => entry.response === "needsAction"),
  events_starting_soon: () => [],
  join_meeting: () => null,
  start_instant_meeting: () => "https://meet.google.com/abc-defg-hij",
  toggle_meeting_float: () => null,
  create_meeting_note: (args) => ({
    id: "demo-meeting-note",
    kind: "doc",
    title: String(args.title),
    created_at: ago(0),
    updated_at: ago(0),
    archived_at: null,
    done_at: null,
  }),

  telegram_status: () => ({ available: true, signed_in: telegramSignedIn(), unread: 3 }),
  telegram_chats: () => TELEGRAM_CHATS,
  telegram_messages: (args) =>
    args.chat === MAYA_CHAT
      ? MAYA_MESSAGES
      : TELEGRAM_CHATS.filter((chat) => chat.id === args.chat).flatMap((chat) =>
          chat.last ? [chat.last] : [],
        ),
  telegram_search: (args) =>
    MAYA_MESSAGES.filter(
      (message) =>
        args.chat === MAYA_CHAT &&
        message.text.toLowerCase().includes(String(args.query).toLowerCase()),
    ).reverse(),
  telegram_mark_read: () => null,
  telegram_start_chat: () => ({
    id: 5_550_404,
    name: "Nika Ahmadi",
    last: null,
    unread: 0,
    muted: false,
    photo: null,
    read_outbox: 0,
    presence: null,
    members: null,
    username: null,
    phone: null,
  }),
  telegram_send: () => null,
  telegram_send_voice: () => null,
  telegram_react: () => null,
  telegram_media: () => DEMO_PICTURE,
  telegram_media_file: () => DEMO_PICTURE.key,
  message_media_open: () => true,
  message_media_download: () => "Pricing deck.pdf",
  open_chat_app: () => null,
  message_media_save: () => false,
  telegram_send_code: () => null,
  telegram_sign_in: (args) => {
    if (args.code === "12345")
      throw { kind: "Invalid", message: "The code expired: ask for a new one." };
    return { step: "password", hint: "first bike" };
  },
  telegram_check_password: () => null,

  whatsapp_status: () => ({ signed_in: whatsappLinked(), pairing: null, unread: 3 }),
  whatsapp_chats: () => (whatsappLinked() ? WHATSAPP_CHATS : []),
  whatsapp_messages: (args) =>
    args.chat === CLIMB_CHAT
      ? CLIMB_MESSAGES
      : WHATSAPP_CHATS.filter((chat) => chat.id === args.chat).flatMap((chat) =>
          chat.last ? [chat.last] : [],
        ),
  whatsapp_older: () => ({ messages: [], end: "start" }),
  whatsapp_search: (args) =>
    CLIMB_MESSAGES.filter(
      (message) =>
        args.chat === CLIMB_CHAT &&
        message.text.toLowerCase().includes(String(args.query).toLowerCase()),
    ).reverse(),
  whatsapp_photo: () => null,
  whatsapp_watch: () => null,
  whatsapp_mark_read: () => null,
  whatsapp_archive: () => null,
  whatsapp_start_chat: () => "41790000003@s.whatsapp.net",
  whatsapp_send: () => null,
  whatsapp_react: () => null,
  whatsapp_media: () => DEMO_PICTURE,
  whatsapp_media_file: () => DEMO_PICTURE.key,
  telegram_send_file: () => null,
  whatsapp_send_file: () => null,
  whatsapp_send_voice: () => null,
  whatsapp_sign_in: () => null,
  whatsapp_pair_phone: () => null,
  whatsapp_sign_out: () => null,

  trello_status: () => ({
    available: true,
    accounts: trelloConnected() ? TRELLO_ACCOUNTS : [],
  }),
  trello_boards: () => (trelloConnected() ? TRELLO_BOARDS : []),
  trello_board: (args) => ({
    columns: [
      { id: "backlog", name: "Backlog" },
      { id: "doing", name: "Doing" },
      { id: "review", name: "Review" },
      { id: "done", name: "Done" },
    ],
    cards: TRELLO_BOARD_CARDS[String(args.board)] ?? [],
    labels: TRELLO_LABELS,
    members: Object.values(TRELLO_PEOPLE),
  }),
  trello_card: (args) => trelloDetail(String(args.card)),
  trello_update_card: () => null,
  trello_create_board: (args) => ({
    id: "tb9",
    name: String(args.name),
    workspace: null,
    workspace_id: null,
    url: "https://trello.com/b/tb9",
    account: String(args.account),
  }),
  trello_create_list: (args) => ({ id: "l9", name: String(args.name) }),
  trello_rename_list: () => null,
  trello_archive_list: () => null,
  trello_add_checklist: (args) => ({ id: "k9", name: String(args.name), items: [] }),
  trello_delete_checklist: () => null,
  trello_add_check_item: (args) => ({ id: "i9", name: String(args.name), checked: false }),
  trello_update_check_item: () => null,
  trello_delete_check_item: () => null,
  trello_add_comment: (args) => ({
    id: "a9",
    author: TRELLO_PEOPLE.maya,
    text: String(args.text),
    date: new Date().toISOString(),
  }),
  trello_move_card: () => 1,
  trello_create_card: (args) => trelloCard("c99", String(args.column), String(args.title)),
  trello_set_due_complete: () => null,
  trello_sign_in: () => ({ available: true, accounts: TRELLO_ACCOUNTS }),
  trello_save_token: () => ({ available: true, accounts: TRELLO_ACCOUNTS }),
  trello_sign_out: () => null,
  trello_cancel_sign_in: () => null,
  trello_open_token_page: () => null,

  sync_status: () => SYNC_STATUS,
  upload_workspace_to_account: () => null,
  github_client_configured: () => true,
  gitlab_client_configured: () => true,
  forge_cli_account: (args) =>
    localStorage.getItem("orbit.demo.forge-cli") === "offer" &&
    (args as { kind: string }).kind === "github"
      ? { kind: "github", host: "github.com", login: "alex-oss" }
      : null,
};

const trelloConnected = (): boolean => localStorage.getItem("orbit.demo.trello") !== "disconnected";

const TRELLO_ACCOUNTS = [
  {
    id: "ta1",
    name: "Alex Martin",
    username: "alexmartin",
    avatar_url: null,
    revoked: false,
  },
  {
    id: "ta2",
    name: "Alex Martin · Northwind",
    username: "alex_northwind",
    avatar_url: null,
    revoked: false,
  },
];

const TRELLO_BOARDS: KanbanBoard_Serialize[] = [
  {
    id: "tb1",
    name: "Lumen launch",
    workspace: "Lumen",
    workspace_id: "w1",
    url: "https://trello.com/b/tb1",
    account: "ta1",
  },
  {
    id: "tb2",
    name: "Website",
    workspace: "Lumen",
    workspace_id: "w1",
    url: "https://trello.com/b/tb2",
    account: "ta1",
  },
  {
    id: "tb4",
    name: "Client onboarding",
    workspace: "Northwind Studio",
    workspace_id: "w2",
    url: "https://trello.com/b/tb4",
    account: "ta2",
  },
  {
    id: "tb5",
    name: "Sprint 14",
    workspace: "Northwind Studio",
    workspace_id: "w2",
    url: "https://trello.com/b/tb5",
    account: "ta2",
  },
  {
    id: "tb3",
    name: "Home projects",
    workspace: null,
    workspace_id: null,
    url: "https://trello.com/b/tb3",
    account: "ta1",
  },
];

const TRELLO_PEOPLE = {
  maya: { id: "m1", name: "Maya Chen", avatar_url: null },
  sam: { id: "m2", name: "Sam Ortiz", avatar_url: null },
  priya: { id: "m3", name: "Priya Raman", avatar_url: null },
};

const TRELLO_LABELS = [
  { id: "lb-marketing", name: "marketing", color: "pink" },
  { id: "lb-copy", name: "copy", color: "yellow" },
  { id: "lb-design", name: "design", color: "purple" },
  { id: "lb-bug", name: "bug", color: "red" },
  { id: "lb-research", name: "research", color: "sky" },
];

const trelloDetail = (id: string): KanbanCardDetail_Serialize => {
  const card = TRELLO_CARDS.find((entry) => entry.id === id) ?? trelloCard(id, "backlog", id);
  return {
    card,
    description:
      "Welcome series for new **Lumen** accounts.\n\n- Day 0: getting started\n- Day 3: invite your team\n- Day 7: tips from power users",
    checklists: [
      {
        id: "k1",
        name: "Emails",
        items: [
          { id: "i1", name: "Welcome", checked: true },
          { id: "i2", name: "Invite your team", checked: true },
          { id: "i3", name: "Power tips", checked: true },
          { id: "i4", name: "Upgrade nudge", checked: false },
          { id: "i5", name: "Feedback ask", checked: false },
        ],
      },
    ],
    comments: [
      {
        id: "a2",
        author: TRELLO_PEOPLE.sam,
        text: "Copy for day 3 is in the doc, ready for review.",
        date: dayAt(-1, 15).toISOString(),
      },
      {
        id: "a1",
        author: TRELLO_PEOPLE.maya,
        text: "Let's keep each email under 120 words.",
        date: dayAt(-2, 10).toISOString(),
      },
    ],
    attachments: [{ id: "f1", name: "onboarding-flow.pdf", url: "https://example.com/flow.pdf" }],
  };
};

const trelloCard = (
  id: string,
  column: string,
  title: string,
  extra: Partial<KanbanCard_Serialize> = {},
): KanbanCard_Serialize => ({
  id,
  column_id: column,
  title,
  pos: Number(id.slice(1)) * 1024,
  url: `https://trello.com/c/${id}`,
  labels: [],
  members: [],
  due: null,
  due_complete: false,
  checklist: null,
  ...extra,
});

const dueIn = (days: number): string => dayAt(days, 17).toISOString();

const TRELLO_CARDS: KanbanCard_Serialize[] = [
  trelloCard("c1", "backlog", "Press kit for the launch", {
    labels: [{ id: "lb-marketing", name: "marketing", color: "pink" }],
    members: [TRELLO_PEOPLE.priya],
  }),
  trelloCard("c2", "backlog", "Pricing page copy", {
    labels: [{ id: "lb-copy", name: "copy", color: "yellow" }],
    due: dueIn(4),
  }),
  trelloCard("c3", "backlog", "Customer quotes for the site"),
  trelloCard("c4", "doing", "Onboarding emails", {
    labels: [{ id: "lb-design", name: "design", color: "purple" }],
    members: [TRELLO_PEOPLE.maya, TRELLO_PEOPLE.sam],
    due: dueIn(1),
    checklist: [3, 5],
  }),
  trelloCard("c5", "doing", "Fix checkout on Safari", {
    labels: [{ id: "lb-bug", name: "bug", color: "red" }],
    members: [TRELLO_PEOPLE.sam],
    due: dueIn(-1),
  }),
  trelloCard("c6", "review", "Launch video cut", {
    labels: [{ id: "lb-marketing", name: "marketing", color: "pink" }],
    members: [TRELLO_PEOPLE.maya],
    checklist: [4, 4],
  }),
  trelloCard("c7", "done", "Beta feedback summary", {
    labels: [{ id: "lb-research", name: "research", color: "sky" }],
    due: dueIn(-3),
    due_complete: true,
  }),
  trelloCard("c8", "done", "Domain and DNS", { members: [TRELLO_PEOPLE.priya] }),
];

/** The cards of each board; boards of the second account show on Home's Due today too. */
const TRELLO_BOARD_CARDS: Record<string, KanbanCard_Serialize[]> = {
  tb1: TRELLO_CARDS,
  tb2: [
    trelloCard("c20", "doing", "Set up status page", {
      labels: [{ id: "lb-backend", name: "backend", color: "sky" }],
      due: dueIn(0),
    }),
  ],
  tb4: [
    trelloCard("c21", "doing", "Draft press kit", {
      labels: [{ id: "lb-marketing", name: "marketing", color: "pink" }],
      due: dueIn(0),
    }),
  ],
};

/** Answers the app's IPC like the Rust backend would, from the demo data above. */
const BUDGET_CSV = [
  "Item,Qty,Unit price,Total",
  "Design system audit,12,95,=B2*C2",
  "Pricing page copy,6,80,=B3*C3",
  "Launch video,1,1200,=B4*C4",
  "Customer interviews,8,60,=B5*C5",
  "",
  "Total,=SUM(B2:B5),,=SUM(D2:D5)",
  "Average,,,=ROUND(AVERAGE(D2:D5);2)",
  "Video share (%),,,=ROUND(D4/D7*100;1)",
].join("\n");

export function answer(command: string, args?: unknown): unknown {
  const handler = HANDLERS[command];
  if (handler) return handler((args ?? {}) as Args);
  // The capture script fails on this prefix: a shot must not depend on a missing answer.
  console.warn(`[demo] unmocked command: ${command}`);
  return null;
}
