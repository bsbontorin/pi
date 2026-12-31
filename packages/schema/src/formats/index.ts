// The format checks of JSON Schema 2020-12, for compile()'s `formats` option. An optional entry point: schemas
// compiled without it treat `format` as an annotation and do not bundle these checks.

import type { FormatCheck } from "../types.ts";
import { IsHostname } from "./typebox/hostname.ts";
import { IsIdnHostname } from "./typebox/idn_hostname.ts";
import {
	IsDate,
	IsDateTime,
	IsDuration,
	IsEmail,
	IsIdnEmail,
	IsIPv4,
	IsIPv6,
	IsIri,
	IsIriReference,
	IsJsonPointer,
	IsJsonPointerUriFragment,
	IsRegex,
	IsRelativeJsonPointer,
	IsTime,
	IsUri,
	IsUriReference,
	IsUriTemplate,
	IsUrl,
	IsUuid,
} from "./typebox.ts";

/**
 * Every format JSON Schema 2020-12 defines, by name, plus `url` and `json-pointer-uri-fragment`, which TypeBox and
 * ajv-formats also check. The checks are adapted from TypeBox 1.3.27 (MIT).
 */
export const formats: Readonly<Record<string, FormatCheck>> = Object.freeze({
	date: IsDate,
	"date-time": IsDateTime,
	duration: IsDuration,
	email: IsEmail,
	hostname: IsHostname,
	"idn-email": IsIdnEmail,
	"idn-hostname": IsIdnHostname,
	ipv4: IsIPv4,
	ipv6: IsIPv6,
	iri: IsIri,
	"iri-reference": IsIriReference,
	"json-pointer": IsJsonPointer,
	"json-pointer-uri-fragment": IsJsonPointerUriFragment,
	regex: IsRegex,
	"relative-json-pointer": IsRelativeJsonPointer,
	time: IsTime,
	uri: IsUri,
	"uri-reference": IsUriReference,
	"uri-template": IsUriTemplate,
	url: IsUrl,
	uuid: IsUuid,
});
