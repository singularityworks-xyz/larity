// Only the native UI preview resolves the HTTP plugin to this module.
import { DEFAULT_POLICY_GUARDRAILS } from "@larity/contracts/default-guardrails";
import {
  conversation,
  type MeetingTranscript,
  transcriptOverview,
  transcriptPageLimit,
  turnAt,
} from "@larity/contracts/transcript";
import type { Client } from "./features/clients/types";
import type { HomeData } from "./features/home/types";
import {
  previewMeetingBrief,
  previewMeetingTitle,
} from "./features/meetings/setup/waiting-room-preview-data";
import type { Meeting } from "./features/meetings/use-meetings";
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
  industry: "B2B software",
  status: "ACTIVE",
  description:
    "Atlas Labs builds workflow software for operations teams. Studio North is helping them redesign workspace invitations and first-run onboarding.",
  metadata: {
    website: "https://atlaslabs.example",
    notes:
      "Maya leads the rollout. Sam owns instrumentation, and Aki coordinates pilot feedback with Customer Success.",
  },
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
  participants: [] as NonNullable<Meeting["participants"]>,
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
const contacts = [
  {
    name: "Maya Chen",
    title: "Director of Product",
    department: "Product",
    role: "PRIMARY_CONTACT",
    email: "maya@atlaslabs.example",
    count: 8,
    last: -120,
    persona: {
      communicationStyle: "Lead with the decision and the evidence behind it.",
      keyPriorities: ["Pilot completion", "Clear rollout criteria"],
      tone: "Direct and concise",
    },
  },
  {
    name: "Sam Rivera",
    title: "Engineering Lead",
    department: "Engineering",
    role: "STAKEHOLDER",
    email: "sam@atlaslabs.example",
    count: 6,
    last: -120,
    persona: {
      communicationStyle: "Share acceptance criteria before discussing dates.",
      keyPriorities: ["Event instrumentation", "Invite-link reliability"],
    },
  },
  {
    name: "Aki Mori",
    title: "Customer Success Lead",
    department: "Customer Success",
    role: "CONTACT",
    email: "aki@atlaslabs.example",
    count: 5,
    last: -1485,
    persona: {
      communicationStyle: "Bring examples from pilot teams.",
      keyPriorities: ["Support readiness", "Pilot feedback"],
    },
  },
  {
    name: "Elena Ortiz",
    title: "VP of Operations",
    department: "Operations",
    role: "DECISION_MAKER",
    email: "elena@atlaslabs.example",
    count: 3,
    last: -2870,
    persona: {
      communicationStyle:
        "Share risks and the approval needed in a short written update.",
      keyPriorities: ["Rollout approval", "Security sign-off"],
    },
  },
].map(({ count, last, ...person }, index) => ({
  ...person,
  id: `contact-${index}`,
  clientId: client.id,
  createdAt: time(-12_960 + index * 1440),
  _count: { meetingParticipations: count },
  meetingParticipations: [{ attendedAt: time(last) }],
}));
const fixtures = new Map<string, unknown>([
  ["/api/home", home],
  ["/api/clients", [client]],
  ["/api/clients/atlas", client],
  ["/api/clients/atlas/members", contacts],

  ["/api/orgs/studio", org],

  ["/api/meetings/roadmap", meeting],
  [
    "/api/meeting-session/atlas-live/status",
    {
      sessionId: "atlas-live",
      meetingId: "roadmap",
      status: "active",
      startedAt: Date.now() - 1_458_000,
    },
  ],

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

const liveMeeting = {
  ...meeting,
  id: "standup",
  title: "Engineering standup",
  status: "LIVE",
  startedAt: time(-10),
  scheduledAt: time(-10),
  _count: { tasks: 0, decisions: 0, participants: 5 },
};
fixtures.set("/api/meeting-session/active", [
  {
    ...liveMeeting,
    meetingId: liveMeeting.id,
    sessionId: "studio-live",
    clientName: client.name,
    participantCount: 5,
    hostName: user.name,
    hostUserId: user.id,
    startedAt: Date.now() - 600_000,
    allowNameCustomization: false,
  },
]);

function previewConversation(title: string) {
  const lines: [number, number, string, string][] = [
    [
      0,
      8,
      "Alex Morgan",
      `Before we get into ${title.toLowerCase()}, what would make this pilot a success for Atlas?`,
    ],
    [
      9,
      11,
      "Sam Rivera",
      "Our support team spends too much time helping customers switch devices. We want them to finish onboarding without calling us.",
    ],
    [
      21,
      5,
      "Maya Chen",
      "The biggest drop happens when they open the link on mobile.",
    ],
    [
      27,
      9,
      "Alex Morgan",
      "I’ve brought two versions of that screen. The first keeps the desktop steps, and the second picks up where you left off.",
    ],
    [38, 4, "Sam Rivera", "Can we see the second one first?"],
    [
      42,
      12,
      "Alex Morgan",
      "Sure. Once you open the link, the team name and invite are already there. You only need to confirm your email and choose a password.",
    ],
    [
      56,
      7,
      "Maya Chen",
      "That saves a lot of typing. Will it still work if someone opens an older invite?",
    ],
    [
      64,
      6,
      "Alex Morgan",
      "Yes. Expired links will let you request a new one from the same screen.",
    ],
    [
      72,
      8,
      "Sam Rivera",
      "Let’s start with five teams before we open this up to everyone. We can get feedback quickly that way.",
    ],
    [82, 4, "Maya Chen", "I can put a shortlist together tomorrow."],
    [
      87,
      9,
      "Alex Morgan",
      "I’ll share the prototype and a short guide. Could we review the feedback together every Friday?",
    ],
    [
      98,
      6,
      "Sam Rivera",
      "Friday mornings work. Could we get the updated timeline this week?",
    ],
    [
      105,
      8,
      "Alex Morgan",
      "Yes, I’ll send it by Friday. I’ll include the proposed dates for the pilot and leave two weeks for QA.",
    ],
    [
      115,
      6,
      "Maya Chen",
      "Who will coordinate the pilot once we’ve picked the teams?",
    ],
    [
      123,
      9,
      "Sam Rivera",
      "I need to check with support. We have two people who could take it on, depending on the launch date.",
    ],
    [
      134,
      7,
      "Alex Morgan",
      "I’ll leave the owner open for now. What do you want to measure during the first week?",
    ],
    [
      142,
      10,
      "Maya Chen",
      "Completion rate and support requests. I’d also like to know how many people start on desktop and finish on a phone.",
    ],
    [
      154,
      5,
      "Sam Rivera",
      "That should tell us whether the handoff is working.",
    ],
    [
      161,
      10,
      "Alex Morgan",
      "Great. We’ll take the second design forward, keep the pilot to five teams, and review the first set of results on Friday.",
    ],
    [
      173,
      6,
      "Sam Rivera",
      "Sounds good. Send the prototype over and we’ll try it with the support team.",
    ],
  ];
  return lines.map(([timestamp, duration, speaker, text]) => ({
    timestamp,
    duration,
    speaker,
    text,
    channel: speaker === "Alex Morgan" ? 0 : 1,
    type: speaker === "Alex Morgan" ? "TEAM" : "EXTERNAL",
  }));
}

const previewMeetings = [
  { ...meeting, _count: { tasks: 0, decisions: 0, participants: 4 } },
  liveMeeting,
  {
    ...meeting,
    id: "cancelled",
    title: "Release retrospective",
    scheduledAt: time(-1800),
    status: "CANCELLED",
    _count: { tasks: 0, decisions: 0, participants: 3 },
  },
  ...[
    "Design kickoff",
    "Pilot rollout planning",
    "Mobile invite prototype walkthrough",
    "Onboarding customer interviews",
    "Product strategy",
    "Quarterly review",
    "Brand guidelines",
    "Mobile usability study",
    "Beta feedback",
    "Pricing workshop",
    "Support handoff",
    "Research readout",
    "Accessibility review",
    "Sprint retrospective",
    "First-run experience",
    "Platform migration",
    "Team planning",
    "Partner demo",
    "Analytics rollout",
    "Design system audit",
    "API integration",
    "Pilot results",
    "Discovery workshop",
    "Project intake",
  ].map((title, index) => {
    const id = index === 0 ? "kickoff" : `review-${index}`;
    const end = -120 - index * 1440 + (index % 4) * 75;
    const outcome = [
      "Agreed to test cross-device onboarding with five pilot teams before expanding access.",
      "Set a two-week pilot and agreed to track invite completion, time to first action, and support requests.",
      "Chose a resume-on-mobile flow and asked Engineering to preserve invite context after sign-in.",
      "Customer interviews identified expired invites and unclear next steps as the main onboarding friction.",
    ][index];
    const minutes = 3;
    const createdAt = time(end);
    const shared = { meetingId: id, clientId: client.id, createdAt };
    const tasks = [
      "Share the revised timeline",
      "Send the prototype to Atlas Labs",
      "Schedule a feedback session",
      "Confirm the launch scope",
    ]
      .slice(0, 4 - (index % 4))
      .map((task, i) => ({
        ...shared,
        id: `${id}-task-${i}`,
        title: task,
        status: "TODO",
        priority: "MEDIUM",
      }));
    const decisions = [
      "Start with a small pilot",
      "Review feedback every Friday",
    ]
      .slice(0, 2 - (index % 3))
      .map((decision, i) => ({
        ...shared,
        id: `${id}-decision-${i}`,
        title: decision,
        content: i
          ? "The design team will collect feedback before each review."
          : "Invite five teams before opening access to everyone.",
        status: "ACTIVE",
        version: 1,
        tags: [],
      }));
    fixtures.set(`/api/meetings/${id}/processing-status`, {
      sessionId: id,
      steps: { transcribe: "done", summary: "done" },
    });
    fixtures.set(`/api/meetings/${id}/insights`, {
      analysis: {
        prose: `The team reviewed progress on ${title.toLowerCase()} and agreed to share the updated timeline with Atlas Labs.`,
        purpose:
          "Choose a mobile onboarding flow and agree on how to test it with Atlas Labs.",
        outcome:
          outcome ??
          "Agreed to capture follow-up feedback before the next review.",
        speakers: [user.name, "Sam Rivera", "Maya Chen"].map((name) => ({
          name,
        })),
        keyMoments: [
          {
            timestamp: 21,
            description:
              "Maya identified the mobile invite link as the biggest drop-off point.",
          },
          {
            timestamp: 72,
            description:
              "Sam proposed testing with five teams before opening access.",
          },
          {
            timestamp: 142,
            description:
              "Maya asked to track customers who finish on a different device.",
          },
        ],
        tone: "Positive",
        clientSentiment: "Interested",
      },
      decisions,
      tasks,
      importantPoints: [
        {
          ...shared,
          id: "point",
          category: "COMMITMENT",
          content: "Alex will send the revised timeline by Friday.",
        },
      ],
      openQuestions: [
        {
          ...shared,
          id: "question",
          question: "Who will coordinate the pilot?",
          status: "OPEN",
        },
      ],
    });
    fixtures.set(`/api/meetings/${id}/transcript`, {
      ...shared,
      id,
      format: "STRUCTURED",
      duration: 180,
      content: JSON.stringify(previewConversation(title)),
    });
    const record = {
      ...meeting,
      id,
      title,
      createdAt: time(end - minutes - 60),
      scheduledAt: time(end - minutes),
      startedAt: time(end - minutes),
      endedAt: createdAt,
      summary: outcome ? { outcome } : null,
      status: "ENDED",
      _count: {
        participants: 4 + (index % 3),
        tasks: tasks.length,
        decisions: decisions.length,
      },
    };
    fixtures.set(`/api/meetings/${id}`, record);
    return record;
  }),
];
const previewClients: Client[] = [
  client,
  ...[
    "Northwind",
    "Forma",
    "Canopy",
    "Orbit",
    "Sundial",
    "Meridian",
    "Juniper",
    "Fable",
    "Cedar",
    "Fieldwork",
    "Studio Noon",
    "Clearwater",
    "Wren",
    "Lumen",
    "Bramble",
    "Elm",
    "Haven",
    "Daybreak",
    "Solstice",
    "Morrow",
    "Anchor",
    "Highline",
    "Pollen",
  ].map(
    (name, index): Client => ({
      ...client,
      name,
      id: name.toLowerCase().split(" ").join("-"),
      slug: name.toLowerCase().split(" ").join("-"),
      industry:
        ["Design", "Technology", "Logistics", "Climate tech"][index % 4] ??
        "Design",
      description:
        index === 0
          ? "Planning a phased enterprise rollout with the operations team."
          : null,
      status:
        ({ 5: "INACTIVE", 8: "ARCHIVED" } as Record<number, Client["status"]>)[
          index
        ] ?? "ACTIVE",
    })
  ),
];
const previewContacts = new Map<string, typeof contacts>([
  [client.id, contacts],
]);
for (const row of previewClients.slice(1, 8)) {
  previewContacts.set(
    row.id,
    contacts.map((contact, index) => ({
      ...contact,
      id: `${row.id}-${index}`,
      clientId: row.id,
      role: index === 0 ? "PRIMARY_CONTACT" : "CONTACT",
    }))
  );
}
const previewPins = new Set<string>();
const previewClientTasks = new Map<string, Record<string, unknown>[]>([
  [
    client.id,
    [
      {
        id: "client-task-1",
        title: "Share the revised launch timeline",
        status: "OPEN",
        dueAt: time(-1440),
        priority: "HIGH",
        meeting: { id: "kickoff", title: "Design kickoff" },
        assignee: { name: "Alex Morgan" },
      },
      {
        id: "client-task-2",
        assignee: { name: "Sam Rivera" },
        meeting: {
          id: "review-2",
          title: "Mobile invite prototype walkthrough",
        },
        title: "Validate cross-device invite events",
        status: "IN_PROGRESS",
        dueAt: time(2880),
        priority: "MEDIUM",
      },
      {
        id: "client-task-3",
        title: "Confirm the five pilot workspaces",
        assignee: { name: "Aki Mori" },
        status: "OPEN",
        dueAt: time(4320),
        priority: "MEDIUM",
        meeting: { id: "review-1", title: "Pilot rollout planning" },
      },
      {
        id: "client-task-4",
        title: "Get approval for the retention window",
        assignee: { name: "Elena Ortiz" },
        status: "BLOCKED",
        dueAt: time(7200),
        priority: "HIGH",
      },
      {
        id: "client-task-5",
        title: "Document invite-link failure cases",
        assignee: { name: "Sam Rivera" },
        status: "DONE",
        priority: "MEDIUM",
        completedAt: time(-360),
        meeting: {
          id: "review-2",
          title: "Mobile invite prototype walkthrough",
        },
      },
    ],
  ],
]);

function clientPreviewImage(
  previous: string | null | undefined,
  method: string,
  init?: RequestInit
) {
  if (previous?.startsWith("blob:")) {
    URL.revokeObjectURL(previous);
  }
  if (method === "DELETE" || !(init?.body instanceof ArrayBuffer)) {
    return null;
  }
  const type = new Headers(init.headers).get("Content-Type") ?? "image/png";
  return URL.createObjectURL(new Blob([init.body], { type }));
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: dispatch for the preview client HTTP routes.
function handlePreviewClients(url: URL, method: string, init?: RequestInit) {
  const [, , resource, id, section, itemId] = url.pathname.split("/");
  if (resource !== "clients") {
    return;
  }
  const fields = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  const params = url.searchParams;
  if (id === "pins" && method === "GET") {
    return reply({ success: true, data: [...previewPins] });
  }
  if (id && section === "pin" && method === "POST") {
    if (fields.pinned) {
      previewPins.add(id);
    } else {
      previewPins.delete(id);
    }
    return reply({ success: true, data: fields });
  }

  if (!id && method === "GET") {
    const search = params.get("search")?.toLowerCase() ?? "";
    const status = params.get("status");
    const offset = Number(params.get("offset") ?? 0);
    const limit = Number(params.get("limit") ?? 50);
    const rows = previewClients.filter((row) => {
      const people = previewContacts.get(row.id) ?? [];
      return (
        (!status || row.status === status) &&
        (!params.has("pinned") || previewPins.has(row.id)) &&
        (!params.has("commitments") ||
          previewClientTasks
            .get(row.id)
            ?.some((task) => task.status !== "DONE")) &&
        [row.name, row.industry, ...people.map(({ name }) => name)].some(
          (value) => value?.toLowerCase().includes(search)
        )
      );
    });
    if (params.get("sort") === "name") {
      rows.sort((left, right) => left.name.localeCompare(right.name));
    }
    return reply({
      success: true,
      data: rows.slice(offset, offset + limit).map((row) => ({
        ...row,
        members: previewContacts.get(row.id)?.slice(0, 3) ?? [],
        meetings: previewMeetings
          .filter(
            (entry) => entry.clientId === row.id && entry.status === "ENDED"
          )
          .slice(0, 1),
        _count: {
          tasks:
            previewClientTasks
              .get(row.id)
              ?.filter((task) => task.status !== "DONE").length ?? 0,
        },
      })),
    });
  }
  if (!id && method === "POST") {
    const newId = crypto.randomUUID();
    const members = (fields.members ?? []).map(
      (person: { name: string; role: string }) => ({
        ...person,
        id: crypto.randomUUID(),
        clientId: newId,
      })
    );
    const row = {
      ...client,
      industry: null,
      description: null,
      ...fields,
      id: newId,
      slug: newId,
      members,
    };
    for (const policy of fields.policies ?? []) {
      previewGuardrails.unshift({
        ...policy,
        clientId: newId,
        id: crypto.randomUUID(),
        isActive: true,
      });
    }
    previewClients.unshift(row);
    previewContacts.set(newId, members);
    return reply({ success: true, data: row });
  }
  if (id === "members" && section) {
    for (const people of previewContacts.values()) {
      const index = people.findIndex((person) => person.id === section);
      const contact = people[index] as
        | ((typeof contacts)[number] & { image?: string | null })
        | undefined;
      if (contact && itemId === "image") {
        contact.image = clientPreviewImage(contact.image, method, init);
        return reply({ success: true, data: { image: contact.image } });
      }
      if (index !== -1 && method === "DELETE") {
        people.splice(index, 1);
        return reply({ success: true });
      }
      if (index !== -1 && method === "PATCH") {
        Object.assign(people[index] ?? {}, fields);
        return reply({ success: true, data: people[index] });
      }
    }
  }
  const row = previewClients.find((entry) => entry.id === id);
  if (!row) {
    return;
  }
  if (section === "image") {
    row.image = clientPreviewImage(row.image, method, init);
    return reply({ success: true, data: { image: row.image } });
  }
  if (section === "overview") {
    return reply({
      success: true,
      data: {
        decisions:
          row.id === client.id
            ? [
                {
                  id: "preview-decision",
                  title: "Keep the rollout phased",
                  content: "Start with two pilot teams before opening access.",
                  meetingId: "kickoff",
                  createdAt: time(-120),
                },
              ]
            : [],
        openQuestions:
          row.id === client.id
            ? [
                {
                  id: "preview-question",
                  question: "Who owns sign-off for the second pilot?",
                  meetingId: "kickoff",
                },
              ]
            : [],
        meetings: previewMeetings
          .filter(
            (meetingRow) =>
              meetingRow.clientId === row.id && meetingRow.status === "ENDED"
          )
          .slice(0, 6),
        policyGuardrails: previewGuardrails.filter(
          (rule) => rule.clientId === row.id && rule.isActive
        ),
        members: previewContacts.get(row.id),
        tasks: (previewClientTasks.get(row.id) ?? [])
          .filter((task) => task.status === "DONE")
          .map((task) => ({
            ...task,
            meetingId:
              (task.meeting as { id?: string } | undefined)?.id ?? null,
          })),
      },
    });
  }
  if (section === "tasks") {
    const tasks = previewClientTasks.get(row.id) ?? [];
    if (method === "POST") {
      const task = { ...fields, id: crypto.randomUUID() };
      tasks.unshift(task);
      previewClientTasks.set(row.id, tasks);
      return reply({ success: true, data: task });
    }
    const item = tasks.find((task) => task.id === itemId);
    if (item && method === "PATCH") {
      item.status = fields.done ? "DONE" : "OPEN";
      item.completedAt = fields.done ? time(0) : null;
      return reply({ success: true, data: { done: fields.done } });
    }
    if (item && method === "PUT") {
      Object.assign(item, fields);
      return reply({ success: true, data: { updated: true } });
    }
    const status = params.get("taskStatus");
    const open = params.has("overdue") || params.has("commitments");
    const filtered = tasks.filter(
      (task) =>
        (!status || task.status === status) &&
        !(open && ["DONE", "CANCELLED"].includes(String(task.status))) &&
        (!params.has("overdue") || Date.parse(String(task.dueAt)) < Date.now())
    );
    const offset = Number(params.get("offset") ?? 0);
    return reply({
      success: true,
      data: filtered.slice(offset, offset + Number(params.get("limit") ?? 25)),
    });
  }
  if (section === "members") {
    const people = previewContacts.get(row.id) ?? [];
    if (method === "POST") {
      const person = { ...fields, id: crypto.randomUUID(), clientId: row.id };
      people.push(person);
      previewContacts.set(row.id, people);
      return reply({ success: true, data: person });
    }
    return reply({ success: true, data: people });
  }
  if (method === "PATCH") {
    Object.assign(row, fields);
  }
  return reply({ success: true, data: row });
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: dispatch for preview meeting mutations.
function previewSetup(path: string, body: string) {
  if (
    !(
      path.startsWith("/api/meetings") ||
      path === "/api/meeting-session/start-adhoc"
    )
  ) {
    return;
  }
  const fields = JSON.parse(body);
  const id = crypto.randomUUID();
  if (path.endsWith("/participants")) {
    const entry = previewMeetings.find(
      (m) => path === `/api/meetings/${m.id}/participants`
    );
    if (entry) {
      const participant = { ...fields, id };
      if (
        !entry.participants.some(
          (person) => person.externalName === participant.externalName
        )
      ) {
        entry.participants = [...entry.participants, participant];
        entry._count.participants++;
      }
      return reply({ success: true, data: participant });
    }
  }
  const live = path === "/api/meeting-session/start-adhoc";
  if (!live && path !== "/api/meetings") {
    return;
  }
  const meetingClient =
    previewClients.find((row) => row.id === fields.clientId) ?? client;
  const participants: NonNullable<Meeting["participants"]> = live
    ? [
        { id: `${id}-host`, role: "HOST", user },
        ...(meetingClient.id === client.id ? contacts.slice(0, 2) : []).map(
          (contact) => ({
            id: `${id}-${contact.id}`,
            role: "PARTICIPANT",
            externalName: contact.name,
          })
        ),
      ]
    : [];
  const entry = {
    ...meeting,
    ...fields,
    client: meetingClient,
    id,
    title: fields.title || (live ? previewMeetingTitle : "Untitled meeting"),
    participants,
    scheduledAt: fields.scheduledAt || time(0),
    status: live ? "LIVE" : "SCHEDULED",
    createdAt: time(0),
    _count: { participants: participants.length, tasks: 0, decisions: 0 },
  };
  previewMeetings.unshift(entry);
  fixtures.set(`/api/meetings/${id}`, entry);
  fixtures.set(
    `/api/meetings/${id}/brief`,
    live
      ? previewMeetingBrief(id)
      : {
          meetingId: id,
          commitments: { mine: [], theirs: [] },
          landmines: [],
          sentiment: "Neutral",
          suggestedAgenda: [],
          tldr: fields.description || entry.title,
        }
  );
  if (
    new Date(entry.scheduledAt).toDateString() === new Date().toDateString()
  ) {
    home.todayMeetings.push(entry);
  }
  if (!live) {
    return reply({ success: true, data: entry });
  }
  const session = {
    sessionId: id,
    meetingId: id,
    startedAt: Date.now(),
    status: "initializing",
    allowNameCustomization: false,
  };
  fixtures.set(`/api/meeting-session/${id}/status`, session);
  return reply({ success: true, data: session });
}

function previewVersions(url: URL, method: string, init?: RequestInit) {
  const path = url.pathname;
  const versions = JSON.parse(localStorage.getItem(path) ?? "[]") as Array<{
    version: number;
    createdAt: string;
    sections: unknown;
  }>;
  if (method === "GET") {
    const view = url.searchParams.get("view");
    const version = url.searchParams.get("version");
    if (version !== null) {
      return reply({
        success: true,
        data: versions.find((row) => row.version === Number(version)) ?? null,
      });
    }
    if (view === "latest") {
      return reply({ success: true, data: versions[0] ?? null });
    }
    if (view === "index") {
      return reply({
        success: true,
        data: versions.map(({ version, createdAt }) => ({
          version,
          createdAt,
        })),
      });
    }
    return reply({ success: true, data: versions });
  }
  const body = JSON.parse(String(init?.body));
  if (body.base !== (versions[0]?.version ?? 0)) {
    return reply(
      {
        success: false,
        error:
          "A newer version is available. Copy your edits before reloading.",
      },
      409
    );
  }
  const createdAt = new Date().toISOString();
  if (!versions.length) {
    versions.push({ version: 0, sections: body.original, createdAt });
  }
  const data = { version: body.base + 1, sections: body.sections, createdAt };
  localStorage.setItem(path, JSON.stringify([data, ...versions]));
  return reply({ success: true, data });
}

const previewTranscriptCache = new WeakMap<
  MeetingTranscript,
  {
    data: ReturnType<typeof conversation>;
    overview: ReturnType<typeof transcriptOverview>;
  }
>();

function previewTranscriptPage(url: URL) {
  const source = fixtures.get(
    url.pathname.replace("/transcript-review", "/transcript")
  ) as MeetingTranscript | undefined;
  if (!source) {
    return reply({ success: false, error: "Transcript not found" }, 404);
  }
  let snapshot = previewTranscriptCache.get(source);
  if (!snapshot) {
    const data = conversation(source);
    snapshot = { data, overview: transcriptOverview(data) };
    previewTranscriptCache.set(source, snapshot);
  }
  const { data, overview } = snapshot;
  const params = url.searchParams;
  const limit = Math.min(
    transcriptPageLimit,
    Number(params.get("limit") ?? 50)
  );
  const after = Number(params.get("after") ?? -1);
  const skip = Number(params.get("skip") ?? 0);
  const q = params.get("q")?.toLocaleLowerCase();
  const speaker = params.get("speaker");
  const time = params.get("time");
  const hits =
    q || speaker
      ? data.turns.filter(
          (turn) =>
            (!speaker || turn.speaker === speaker) &&
            (!q ||
              `${turn.speaker} ${turn.text}`.toLocaleLowerCase().includes(q))
        )
      : data.turns;
  const focus =
    time === null ? null : (turnAt(data.turns, Number(time))?.index ?? null);
  const start =
    focus === null ? after + 1 : Math.max(0, focus - Math.floor(limit / 2));
  const rows = (
    q || speaker
      ? hits.filter((turn) => turn.index >= start)
      : hits.slice(start)
  ).slice(skip, skip + limit + 1);
  const turns = rows.slice(0, limit);
  const [lastTurn] = turns.slice(-1);
  return reply({
    success: true,
    data: {
      focus,
      revision: "00000000-0000-4000-8000-000000000001",
      overview: params.has("revision") ? undefined : overview,
      total: params.get("count") === "omit" ? undefined : hits.length,
      next: rows.length > turns.length ? lastTurn?.index : null,
      turns,
    },
  });
}

function handleMeetings(url: URL, method: string, init?: RequestInit) {
  const path = url.pathname;
  if (method === "POST" && typeof init?.body === "string") {
    return previewSetup(path, init.body);
  }
  const params = url.searchParams;
  if (url.pathname === "/api/meetings" && method === "GET") {
    const offset = Number(params.get("offset") ?? 0);
    const limit = Number(params.get("limit") ?? 50);
    const rows = previewMeetings.filter(
      (row) =>
        (!params.has("status") || params.get("status") === row.status) &&
        (!params.has("clientId") || params.get("clientId") === row.clientId) &&
        `${row.title} ${row.client.name}`
          .toLowerCase()
          .includes(params.get("search")?.toLowerCase() ?? "")
    );
    return reply({ success: true, data: rows.slice(offset, offset + limit) });
  }
  if (method === "DELETE") {
    const index = previewMeetings.findIndex(
      (row) => url.pathname === `/api/meetings/${row.id}`
    );
    if (index < 0 || previewMeetings[index]?.status === "LIVE") {
      return;
    }
    const [deleted] = previewMeetings.splice(index, 1);
    if (!deleted) {
      return;
    }
    const { id } = deleted;
    localStorage.removeItem(`/api/meetings/${id}/brief-versions`);
    home.recentActivity = home.recentActivity.filter((row) => row.id !== id);
    home.todayMeetings = home.todayMeetings.filter((row) => row.id !== id);
    home.openCommitments = home.openCommitments.filter(
      (row) => row.meetingId !== id
    );
    if (home.nextMeeting?.id === id) {
      home.nextMeeting = null;
    }
    for (const key of fixtures.keys()) {
      if (key === url.pathname || key.startsWith(`${url.pathname}/`)) {
        fixtures.delete(key);
      }
    }
    return reply({ success: true, data: { id } });
  }
}

const guardrailsPath = "/api/policy-guardrails/";
const previewGuardrailAction =
  /^\/api\/policy-guardrails\/([^/]+)\/(activate|deactivate)$/;
const previewGuardrails: Array<
  (typeof DEFAULT_POLICY_GUARDRAILS)[number] & { id: string; clientId?: string }
> = [
  ...DEFAULT_POLICY_GUARDRAILS.map((rule, index) => ({
    ...rule,
    id: `default-${index + 1}`,
  })),
  {
    id: "atlas-scope",
    name: "Confirm scope before promising dates",
    description: "Check with product when a client requests a new date.",
    severity: "WARNING",
    ruleType: "CUSTOM",
    isActive: true,
    clientId: client.id,
  },
  {
    id: "atlas-pilot",
    name: "Keep pilot access limited",
    description:
      "Flag any promise to invite teams beyond the five workspaces approved for the pilot.",
    severity: "WARNING",
    ruleType: "CUSTOM",
    isActive: true,
    clientId: client.id,
  },
  {
    id: "atlas-data",
    name: "Keep customer data out of demos",
    description:
      "Use the sandbox workspace and synthetic records for every external demo.",
    severity: "BLOCK",
    ruleType: "NDA",
    isActive: true,
    clientId: client.id,
  },
  {
    id: "atlas-brand",
    name: "Use the rollout name in external notes",
    description: "Use Workspace Onboarding Pilot in client-facing material.",
    severity: "INFO",
    ruleType: "TERMINOLOGY",
    isActive: false,
    clientId: client.id,
  },
];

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

function handleGuardrail(path: string, method: string, init?: RequestInit) {
  if (
    path === guardrailsPath &&
    method === "POST" &&
    typeof init?.body === "string"
  ) {
    const rule = {
      ...JSON.parse(init.body),
      id: crypto.randomUUID(),
      isActive: true,
    };
    previewGuardrails.unshift(rule);
    return reply({ success: true, data: rule });
  }
  if (
    path.startsWith(guardrailsPath) &&
    (method === "PATCH" || method === "DELETE")
  ) {
    const index = previewGuardrails.findIndex(
      (rule) => path === `${guardrailsPath}${rule.id}`
    );
    const rule = previewGuardrails[index];
    if (rule && method === "DELETE") {
      previewGuardrails.splice(index, 1);
      return reply({ success: true, data: { id: rule.id } });
    }
    if (rule && typeof init?.body === "string") {
      Object.assign(rule, JSON.parse(init.body));
      return reply({ success: true, data: rule });
    }
  }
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
const previewLiveMutation =
  /^\/api\/meetings\/([^/]+)\/(preview-finish|speaker-mappings)$/;

function finishLivePreview(id: string) {
  const entry = previewMeetings.find((item) => item.id === id);
  if (entry?.status === "LIVE") {
    entry.status = "ENDED";
    fixtures.set(`/api/meetings/${id}/processing-status`, {
      meetingId: id,
      sessionId: id,
      steps: { transcribe: "done", summary: "done" },
      overall: "complete",
    });
    fixtures.set(`/api/meetings/${id}/insights`, {
      analysis: {
        purpose: entry.title,
        outcome:
          "Agreed to review the pilot scope before confirming the rollout date.",
        speakers: [user.name, "Maya Chen", "Sam Rivera"].map((name) => ({
          name,
        })),
      },
      decisions: [],
      tasks: [],
      openQuestions: [],
      importantPoints: [],
    });
    fixtures.set(`/api/meetings/${id}/transcript`, {
      id,
      meetingId: id,
      format: "STRUCTURED",
      duration: 180,
      content: JSON.stringify(previewConversation(entry.title)),
    });
  }
  return reply({ success: true, data: entry ?? null });
}

function previewMeetingResponse(url: URL, method: string, init?: RequestInit) {
  const mutation =
    method === "POST" ? previewLiveMutation.exec(url.pathname) : null;
  if (mutation?.[1]) {
    return mutation[2] === "preview-finish"
      ? finishLivePreview(mutation[1])
      : reply({ success: true, data: {} });
  }

  if (url.pathname.endsWith("/brief-versions")) {
    return previewVersions(url, method, init);
  }
  if (url.pathname.endsWith("/transcript-review")) {
    return previewTranscriptPage(url);
  }
  return handleMeetings(url, method, init);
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
  const clientResponse = handlePreviewClients(url, method, init);
  if (clientResponse) {
    return clientResponse;
  }
  const meetingResponse = previewMeetingResponse(url, method, init);
  if (meetingResponse) {
    return meetingResponse;
  }
  const settingsResponse = handlePreviewSettings(path, method, init);
  if (settingsResponse) {
    return settingsResponse;
  }
  const guardrailResponse = handleGuardrail(path, method, init);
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
