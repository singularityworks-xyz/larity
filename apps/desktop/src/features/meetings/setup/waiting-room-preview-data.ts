import type { MeetingBrief } from "../use-meeting-brief";

export const previewMeetingTitle = "Product launch review";

const suggestedAgenda = [
  "Review the updated prototype",
  "Decide on the launch date",
  "Assign owners for follow-ups",
  "Confirm which customers will join the pilot",
];

export const previewAgendaItems = suggestedAgenda
  .slice(0, 3)
  .map((text, index) => ({
    id: `agenda-${index}`,
    text,
  }));

export function previewMeetingBrief(meetingId: string): MeetingBrief {
  return {
    meetingId,
    sentiment: "Positive",
    tldr: "Atlas Labs approved the desktop direction at the last review. The mobile flow is ready to demo today, and the team needs to agree on launch timing and who owns the pilot.",
    landmines: [
      {
        id: "preview-qa",
        category: "Schedule",
        text: "Sam needs two weeks for QA once the mobile flow is locked.",
      },
    ],
    suggestedAgenda,
    commitments: {
      mine: [
        {
          id: "preview-handoff",
          status: "TODO",
          text: "Share the updated design handoff with Maya.",
        },
      ],
      theirs: [
        {
          id: "preview-pilot",
          status: "TODO",
          text: "Atlas Labs to send the final list of pilot customers.",
        },
      ],
    },
  };
}
