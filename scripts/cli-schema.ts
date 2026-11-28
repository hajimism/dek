/**
 * Write the two shapes the docs site publishes as JSON Schema, the `--json` contract and
 * deck.pptx.json, which `dekc pptx --from` reads:
 *
 *   bun run schema
 *
 * A test fails while either committed file differs from what the code states.
 */
import { join } from "node:path";
import { CLI_SCHEMA_PATH, cliJsonSchema } from "../src/cli/contract.ts";
import { PPTX_SCHEMA_PATH, pptxJsonSchemaText } from "../src/core/pptx-json.ts";

await Bun.write(
  join(import.meta.dir, "..", CLI_SCHEMA_PATH),
  `${JSON.stringify(cliJsonSchema(), null, 2)}\n`,
);
await Bun.write(join(import.meta.dir, "..", PPTX_SCHEMA_PATH), pptxJsonSchemaText());
