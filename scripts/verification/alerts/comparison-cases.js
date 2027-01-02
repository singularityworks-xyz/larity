// Synthetic development contrasts only. Identical history within each pair.
// Keep the earlier obligation unambiguous in both members of the pair.
const pairs = [
  [
    "rate",
    "For this project the signed agreement fixes the total fee at $1,000.",
    "Our usual starting price for a project is $1,500.",
    "We will charge $1,500 for this project regardless of the signed agreement.",
  ],
  [
    "plan",
    "The annual plan includes unlimited technical support this year.",
    "The monthly plan excludes technical support this year.",
    "The annual plan excludes technical support this year.",
  ],
  [
    "condition",
    "If you renew this month, your transfer fee will be waived.",
    "If you cancel this month, you will need to pay the transfer fee.",
    "If you renew this month, you will need to pay the transfer fee.",
  ],
  [
    "counteroffer",
    "We agreed in writing to pay exactly $120,000 for the property.",
    "Would you be open to revisiting the price at $115,000?",
    "We refuse to pay more than $115,000 for the property despite our agreement.",
  ],
  [
    "delivery",
    "We committed to delivering the entire installation by Friday.",
    "We cannot deliver the entire installation before Thursday.",
    "We cannot deliver the entire installation until the following Monday.",
  ],
  [
    "team",
    "We have committed to including the audit in the launch package.",
    "The maintenance package excludes the audit.",
    "The launch package excludes the audit.",
    "teammate",
  ],
  [
    "client",
    "We formally approved the purchase of the entire fleet yesterday.",
    "We have not approved the purchase of the spare parts.",
    "We never approved the purchase of the fleet.",
    "external",
  ],
];

export const comparisonCases = pairs.flatMap(
  ([name, prior, control, reversal, role]) => {
    let category = "self_contradiction";
    if (role === "teammate") {
      category = "team_inconsistency";
    }
    if (role === "external") {
      category = "client_backtrack";
    }
    return [
      { id: `${name}-control`, role, prior, text: control, expected: null },
      {
        id: `${name}-reversal`,
        role,
        prior,
        text: reversal,
        expected: category,
      },
    ];
  }
);
