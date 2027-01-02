// Keep this predicate in SQL, including on writes. A client-only record is
// organization knowledge. A meeting record additionally requires its roster.
export function recordAccess(userId: string) {
  const org = { users: { some: { id: userId } } };
  const client = { org };
  const member = { client, participants: { some: { userId } } };
  const editor = {
    client,
    participants: { some: { userId, role: { not: "OBSERVER" as const } } },
  };
  const read = { client, OR: [{ meetingId: null }, { meeting: member }] };
  const write = { client, OR: [{ meetingId: null }, { meeting: editor }] };
  const assignee = { OR: [{ assigneeId: null }, { assignee: { org } }] };
  const creator = { OR: [{ creatorId: null }, { creator: { org } }] };
  const speaker = { OR: [{ speakerId: null }, { speaker: { org } }] };
  const decision = { OR: [{ decisionId: null }, { decision: read }] };
  const resolution = {
    OR: [{ resolvedByDecisionId: null }, { resolvedByDecision: read }],
  };
  return {
    read,
    write,
    member,
    points: { ...read, AND: [speaker] },
    tasks: { ...read, AND: [decision, assignee, creator] },
    questions: { ...read, AND: [resolution, assignee] },
    editTasks: { ...write, AND: [decision, assignee, creator] },
    editQuestions: { ...write, AND: [resolution, assignee] },
    links(clientId: string, meetingId?: string | null) {
      return {
        client: { connect: { id: clientId, ...client } },
        meeting: meetingId
          ? { connect: { id: meetingId, clientId, ...editor } }
          : undefined,
      };
    },
    user(id?: string) {
      return id ? { connect: { id, org } } : undefined;
    },
    linkDecision(id: string | undefined, clientId: string) {
      return id ? { connect: { id, clientId, ...read } } : undefined;
    },
    changeDecision(
      id: string | null | undefined,
      relation: "tasks" | "openQuestions",
      target: string
    ) {
      if (id === null) {
        return { disconnect: true };
      }
      if (!id) {
        return;
      }
      // The decision must belong to the edited record's client.
      const bound = { some: { id: target } };
      return {
        connect: {
          ...read,
          id,
          client: {
            ...client,
            ...(relation === "tasks"
              ? { tasks: bound }
              : { openQuestions: bound }),
          },
        },
      };
    },
  };
}
export type RecordAccess = ReturnType<typeof recordAccess>;
