import { type TSchema, Type } from "typebox";
import { KEYBINDINGS, KeybindingValueSchema, keybindingValueSchema } from "./keybindings.ts";

export { KeybindingValueSchema } from "./keybindings.ts";

const properties: Record<string, TSchema> = {
	$schema: Type.Optional(Type.String()),
};

for (const [id, definition] of Object.entries(KEYBINDINGS)) {
	properties[id] = Type.Optional(
		keybindingValueSchema({
			description: definition.description,
		}),
	);
}

export const KeybindingsSchema = Type.Object(properties, {
	additionalProperties: KeybindingValueSchema,
});
