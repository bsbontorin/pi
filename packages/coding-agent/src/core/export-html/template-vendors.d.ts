import type { MarkedExtension } from "marked";
/**
 * The tokenizer `this` type comes directly from marked's `emStrong` API.
 * Its `rules.inline` exposes `emStrongLDelim`, `emStrongRDelimAst`, and
 * `punctuation`; `rules.other` exposes `unicodeAlphaNumeric`; and `lexer`
 * exposes `inlineTokens`, which are the members used by the CJK vendor.
 */
export type ExportHtmlMarkedCjkTokenizer = NonNullable<NonNullable<MarkedExtension["tokenizer"]>["emStrong"]>;
export type ExportHtmlMarkedCjkTokenizerThis = ThisParameterType<ExportHtmlMarkedCjkTokenizer>;

/**
 * The viewer currently configures only synchronous marked extensions, so the
 * local declaration intentionally models `parse` as returning a string rather
 * than exposing marked's async Promise overload.
 */
export type ExportHtmlMarked = {
	use(...extensions: MarkedExtension<string, string>[]): ExportHtmlMarked;
	parse(source: string): string;
};

/** The bundled marked-cjk-friendly vendor always returns this tokenizer object. */
export type ExportHtmlMarkedCjkFriendly = () => {
	tokenizer: {
		emStrong: ExportHtmlMarkedCjkTokenizer;
	};
};

export type ExportHtmlHighlightResult = {
	value: string;
};

/**
 * Minimal API used from the bundled Highlight.js browser build. The vendored
 * file identifies itself as Highlight.js 11.9.0; the package manifest still
 * declares 10.7.3, but these consumed methods have the same signatures.
 */
export type ExportHtmlHighlightJs = {
	highlight(source: string, options: { language: string }): ExportHtmlHighlightResult;
	highlightAuto(source: string): ExportHtmlHighlightResult;
	getLanguage(language: string): unknown | undefined;
};
