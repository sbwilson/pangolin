import { z } from "zod";

/**
 * Converts a Zod schema into a JSON Schema object suitable for
 * OpenAI structured output (`response_format.json_schema.schema`)
 * and Anthropic forced tool calls (`tool.input_schema`).
 */
export function zodToJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  const { $schema: _, ...cleanSchema } = jsonSchema;
  return cleanSchema;
}

/** A JSON Schema node as it comes out of `z.toJSONSchema`: a plain object of keywords. */
type SchemaNode = Record<string, unknown>;

/**
 * Make an optional property node accept `null`, the way a strict endpoint says an unfilled
 * field must be spelled (the 400 to a strict OpenAI-compat endpoint reads "strict schemas
 * require every property (use null for optional values)"). Whatever the node already says
 * is kept; only the null branch is added, to `type` when it is a type, to `anyOf`/`oneOf`
 * when the node branches.
 */
function withNull(node: SchemaNode): SchemaNode {
  // Widening `type` alone leaves an `enum` that rejects null; a spec-compliant strict
  // validator still refuses a null answer, so the null value joins the enum too.
  const widened = (next: SchemaNode): SchemaNode =>
    Array.isArray(next.enum) && !next.enum.includes(null)
      ? { ...next, enum: [...next.enum, null] }
      : next;
  const type = node.type;
  if (typeof type === "string") {
    return type === "null" ? node : widened({ ...node, type: [type, "null"] });
  }
  if (Array.isArray(type)) {
    return type.includes("null") ? node : widened({ ...node, type: [...type, "null"] });
  }
  for (const branch of ["anyOf", "oneOf"] as const) {
    const branches = node[branch];
    if (Array.isArray(branches)) {
      const hasNull = branches.some(
        (b) => typeof b === "object" && b !== null && (b as SchemaNode).type === "null",
      );
      return hasNull ? node : { ...node, [branch]: [...branches, { type: "null" }] };
    }
  }
  return { anyOf: [node, { type: "null" }] };
}

/**
 * Normalizes a converted JSON Schema the way a strict OpenAI-compat endpoint requires
 * (story 14.11): every object property listed in `required`, with optionality carried as
 * a `null` type union instead. Recursive through `items`, `anyOf` and nested objects;
 * `additionalProperties: false` and every constraint stay as the converter wrote them,
 * and a schema that already satisfies the rule is returned with its keywords untouched.
 */
export function normalizeSchemaForStrictMode(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  return normalizeNode(schema) as Record<string, unknown>;
}

function normalizeNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(normalizeNode);
  }
  if (typeof node !== "object" || node === null) return node;
  const source = node as Record<string, unknown>;
  const hasProperties =
    typeof source.properties === "object" &&
    source.properties !== null &&
    !Array.isArray(source.properties);
  const required = Array.isArray(source.required) ? (source.required as unknown[]) : [];
  const out: SchemaNode = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "required" && hasProperties) {
      // Written by the `properties` branch below, at `properties`' own position.
      continue;
    }
    if (key === "properties" && hasProperties) {
      const props: SchemaNode = {};
      for (const [name, prop] of Object.entries(value as SchemaNode)) {
        const child = normalizeNode(prop);
        const optional = !required.includes(name);
        props[name] =
          optional && typeof child === "object" && child !== null && !Array.isArray(child)
            ? withNull(child as SchemaNode)
            : child;
      }
      out.properties = props;
      // Every property is required on the wire; the optionality moved into the null unions.
      out.required = Object.keys(value as SchemaNode);
    } else {
      out[key] = normalizeNode(value);
    }
  }
  return out;
}
