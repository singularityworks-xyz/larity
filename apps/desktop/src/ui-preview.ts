// Only the native UI preview resolves the HTTP plugin to this module.
import { DEFAULT_POLICY_GUARDRAILS } from "@larity/contracts/default-guardrails";
import type { Client } from "./features/clients/types";
import type { HomeData } from "./features/home/types";
import type { OrgInvite } from "./features/org-invites/use-org-invites";

const time = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();
const org = {
  id: "studio",
  name: "Studio North",
  image: null as string | null,
};
const user = {
  id: "demo",
  name: "Alex Morgan",
  image: null as string | null,
  timezone: null as string | null,
  email: "alex@example.invalid",
  orgId: org.id,
  role: "OWNER",
};
const client: Client = {
  id: "atlas",
  name: "Atlas Labs",
  slug: "atlas",
  industry: "Technology",
  status: "ACTIVE",
  description: "Product strategy and design",
  orgId: org.id,
  createdAt: time(-14_400),
  updatedAt: time(-60),
};
const meeting = {
  id: "roadmap",
  title: "Product roadmap review",
  client,
  clientId: client.id,
  createdAt: time(-1440),
  scheduledAt: time(30),
  status: "SCHEDULED",
  attendeeCount: 4,
  briefStatus: "prepped",
  participants: [],
} as const;
const previewTask = (id: string, title: string, dueMinutes: number) => ({
  id,
  title,
  dueAt: time(dueMinutes),
  client,
  meeting: { id: "kickoff", title: "Design kickoff" },
});
const upcomingTasks = [
  previewTask("task-1", "Confirm the production budget", 170),
  previewTask("task-2", "Share the design handoff notes", 1440),
  previewTask("task-3", "Send mobile navigation options", 2880),
  previewTask("task-4", "Confirm the launch timeline", 4320),
];
const overdueTasks = [
  previewTask("late-1", "Send the revised proposal", -1800),
  previewTask("late-2", "Confirm prototype access", -1440),
  previewTask("late-3", "Share the approved scope", -720),
];
function previewTaskPage(params: URLSearchParams) {
  const tasks =
    params.get("queue") === "overdue" ? overdueTasks : upcomingTasks;
  const offset = Number(params.get("offset") ?? 0);
  return {
    success: true,
    data: { total: tasks.length, items: tasks.slice(offset, offset + 20) },
  };
}
const home: HomeData = {
  dueTasks: { total: upcomingTasks.length, items: upcomingTasks.slice(0, 3) },
  overdueTasks: { total: overdueTasks.length, items: overdueTasks.slice(0, 2) },
  nextMeeting: { ...meeting, startsInMinutes: 30 },
  todayMeetings: [meeting],
  recentActivity: [
    {
      id: "kickoff",
      title: "Design kickoff",
      client,
      endedAt: time(-120),
      durationMs: 1_800_000,
      decisionsExtracted: 2,
      commitmentsCaptured: 3,
      tasksCreated: 4,
    },
  ],
  openCommitments: [
    {
      id: "draft",
      client,
      content: "Share the revised launch timeline",
      createdAt: time(-120),
      meetingId: "kickoff",
      meetingTitle: "Design kickoff",
    },
  ],
};
const fixtures = new Map<string, unknown>([
  ["/api/home", home],
  [
    "/api/meetings/kickoff/processing-status",
    {
      sessionId: "demo-session",
      steps: { transcribe: "done", summary: "done" },
    },
  ],
  [
    "/api/meetings/kickoff/insights",
    {
      analysis: null,
      decisions: [],
      importantPoints: [],
      openQuestions: [],
      tasks: [],
    },
  ],
  ["/api/clients", [client]],
  ["/api/clients/atlas", client],
  ["/api/clients/atlas/members", []],
  ["/api/meeting-session/active", []],
  ["/api/orgs/studio", org],

  ["/api/meetings", [meeting]],
  [
    "/api/meetings/roadmap/brief",
    {
      meetingId: meeting.id,
      commitments: { mine: [], theirs: [] },
      landmines: [],
      sentiment: "Positive",
      suggestedAgenda: ["Review the prototype", "Agree on launch milestones"],
      tldr: "Align the team on launch priorities.",
    },
  ],
]);

const guardrailsPath = "/api/policy-guardrails/";
const previewGuardrailAction =
  /^\/api\/policy-guardrails\/(default-\d+)\/(activate|deactivate)$/;
const previewGuardrails = DEFAULT_POLICY_GUARDRAILS.map((rule, index) => ({
  ...rule,
  id: `default-${index + 1}`,
}));

const previewInvites: OrgInvite[] = [
  {
    id: "preview-invite",
    code: "6DC028B150AD",
    role: "MEMBER",
    invitedByUser: { name: "Sam Lee" },
    createdAt: time(-1440),
    expiresAt: time(8640),
  },
  {
    id: "preview-used",
    code: "204C5631F20D",
    role: "MEMBER",
    invitedByUser: { name: "Sam Lee" },
    usedByUser: { name: "Jamie Chen" },
    createdAt: time(-2880),
    usedAt: time(-2400),
    expiresAt: time(7200),
  },
  {
    id: "preview-expired",
    code: "81ED70436B9C",
    role: "MEMBER",
    invitedByUser: { name: user.name },
    createdAt: time(-11_520),
    expiresAt: time(-1440),
  },
];

const reply = (value: unknown, status = 200) =>
  Promise.resolve(Response.json(value, { status }));
function handleInvite(path: string, method: string, init?: RequestInit) {
  if (path === "/api/orgs/studio/invites/history" && method === "GET") {
    return reply({
      success: true,
      data: {
        items: previewInvites.filter(
          (item) =>
            item.usedAt ||
            item.revokedAt ||
            Date.parse(item.expiresAt) <= Date.now()
        ),
      },
    });
  }
  if (path === "/api/orgs/studio/invites" && method === "GET") {
    return reply({
      success: true,
      data: previewInvites.filter(
        (item) =>
          !(item.usedAt || item.revokedAt) &&
          Date.parse(item.expiresAt) > Date.now()
      ),
    });
  }
  if (path === "/api/orgs/studio/invites" && method === "POST") {
    const payload = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const id = crypto.randomUUID();
    const invite: OrgInvite = {
      id,
      code: id.split("-").join("").slice(0, 12).toUpperCase(),
      role: "MEMBER",
      createdAt: time(0),
      expiresAt: time((payload.ttlHours ?? 168) * 60),
      invitedByUser: { name: user.name },
    };
    previewInvites.unshift(invite);
    return reply({ success: true, data: invite });
  }
  if (method === "DELETE" && path.startsWith("/api/orgs/invites/")) {
    const invite = previewInvites.find(
      (item) => item.id === path.split("/").pop()
    );
    if (invite) {
      invite.revokedAt = time(0);
    }
    return reply({ success: true, data: { success: true } });
  }
}

const previewMembers = [
  user,
  {
    id: "sam",
    name: "Sam Lee",
    email: "sam@example.invalid",
    image: null,
    role: "ADMIN",
  },
  {
    id: "jamie",
    name: "Jamie Chen",
    email: "jamie@example.invalid",
    image: null,
    role: "MEMBER",
  },
];

function previewImage(body: BodyInit | null | undefined, type: string) {
  if (!(body instanceof ArrayBuffer)) {
    return null;
  }
  return new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(new Blob([body], { type }));
  });
}

async function handlePreviewProfile(
  path: string,
  method: string,
  init?: RequestInit
) {
  const target = path.startsWith("/api/account") ? user : org;
  if (path.endsWith("/image")) {
    if (method === "PUT" || method === "DELETE") {
      target.image =
        method === "PUT"
          ? await previewImage(
              init?.body,
              new Headers(init?.headers).get("Content-Type") ?? "image/png"
            )
          : null;
      return reply({ success: true, data: { image: target.image } });
    }
  } else if (method === "PATCH" && typeof init?.body === "string") {
    const body = JSON.parse(init.body);
    if (typeof body.name === "string") {
      target.name = body.name;
    }
    if (target === user) {
      user.timezone = body.timezone ?? null;
    }
  }
  return reply({ success: true, data: target });
}

function handlePreviewMember(path: string, method: string, init?: RequestInit) {
  if (method === "GET") {
    return reply({ success: true, data: previewMembers });
  }
  const member = previewMembers.find(
    (item) => item.id === path.split("/").pop()
  );
  if (!member || member === user) {
    return reply(
      { success: false, message: "This member cannot be managed." },
      403
    );
  }
  if (method === "DELETE") {
    previewMembers.splice(previewMembers.indexOf(member), 1);
  } else if (method === "PATCH" && typeof init?.body === "string") {
    member.role = JSON.parse(init.body).role;
  }
  return reply({ success: true, data: { changed: true } });
}

function handleGuardrail(path: string, method: string) {
  const guardrailAction = previewGuardrailAction.exec(path);
  if (method === "POST" && guardrailAction) {
    const [, id, action] = guardrailAction;
    const rule = previewGuardrails.find((candidate) => candidate.id === id);
    if (rule) {
      rule.isActive = action === "activate";
      return reply({ success: true, data: rule });
    }
  }
}

let hasOrg = true;
function handlePreviewSettings(
  path: string,
  method: string,
  init?: RequestInit
) {
  if (path.startsWith("/api/workspace/studio/members")) {
    return handlePreviewMember(path, method, init);
  }
  if (
    path.startsWith("/api/account") ||
    path.startsWith("/api/workspace/studio")
  ) {
    return handlePreviewProfile(path, method, init);
  }
  return handleInvite(path, method, init);
}
let signedIn = !["/login", "/register", "/welcome"].includes(location.pathname);
const browserFetch = window.fetch.bind(window);
const browser: Window = window;
browser.fetch = (input, init) => {
  const url = new URL(
    input instanceof Request ? input.url : input,
    location.href
  );
  if (url.origin !== "https://ui.invalid") {
    return browserFetch(input, init);
  }
  const path = url.pathname;
  const method =
    init?.method ?? (input instanceof Request ? input.method : "GET");
  const settingsResponse = handlePreviewSettings(path, method, init);
  if (settingsResponse) {
    return settingsResponse;
  }
  const guardrailResponse = handleGuardrail(path, method);
  if (guardrailResponse) {
    return guardrailResponse;
  }
  switch (path) {
    case guardrailsPath:
      if (method === "GET") {
        return reply({ success: true, data: previewGuardrails });
      }
      break;
    case "/api/home/tasks":
      return reply(previewTaskPage(url.searchParams));
    case "/health":
      return reply({ ok: true });
    case "/auth/get-session":
      return reply(
        signedIn
          ? {
              user: hasOrg ? user : { ...user, orgId: null },
              session: {
                id: "preview",
                userId: user.id,
                expiresAt: time(1440),
              },
            }
          : null
      );
    case "/auth/revoke-other-sessions":
      return reply({ status: true });
    case "/auth/sign-out":
      signedIn = false;
      return reply({ success: true });
    case "/auth/sign-in/email":
    case "/auth/sign-up/email":
      hasOrg = path === "/auth/sign-in/email";
      signedIn = true;
      return reply({ user: hasOrg ? user : { ...user, orgId: null } });
    case "/api/orgs":
    case "/api/orgs/join":
      hasOrg = true;
      return reply({ success: true, data: org });
    default:
      break;
  }
  if (method === "GET" && fixtures.has(path)) {
    return reply({ success: true, data: fixtures.get(path) });
  }
  return reply(
    { success: false, message: "This action is unavailable in UI preview." },
    404
  );
};

export const fetch = browser.fetch;
