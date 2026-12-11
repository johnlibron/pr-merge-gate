export const QUESTIONS = {
  destructive: {
    type: "yes/no",
    text: "Does this pull request delete, overwrite or bulk-change existing production records, or add a one-off task or script that writes to production data?",
    criteria: {
      no: "only changes code paths for future requests, tests, logging, or read-only checks",
      yes: "deletes, restores, relinks, reassigns or rewrites stored production records",
    },
  },
  needs_human: {
    type: "yes/no",
    text: "Before this pull request can merge or take effect, does a person still need to make a product, finance or scope decision, or run a manual step such as a script, a deploy order or a confirmation?",
    criteria: {
      no: "a code reviewer can approve and merge it on its own",
      yes: "it waits on a decision, a confirmation, another deploy, or a person running something",
    },
  },
  risk: {
    type: "score 0-2",
    text: "How risky is merging this pull request into production?",
    criteria: {
      low: "tests, logging, read-only checks, copy or a small isolated fix",
      medium: "changes behaviour of one feature or a few jobs",
      high: "touches invoices, fees, money, client accounts, auth, many records, or bulk data repair",
    },
  },
};

export function cleanBody(body) {
  return (body || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```mermaid[\s\S]*?```/g, "[diagram removed]")
    .replace(/\r\n/g, "\n")
    .trim();
}
