/** Types for the rules shared with the server (api/_lib/listcore.mjs). */
// @ts-ignore plain JS module shared with the Vercel function
import * as core from '../../../../api/_lib/listcore.mjs';

export type BlockType = 'p' | 'h1' | 'h2' | 'li' | 'ck' | 'qt';
export interface Run { s: string; f?: string; by: string; w?: string; o?: string }
export interface Block { id: string; t: BlockType; d?: boolean; r: Run[]; at: number; m?: string[] }
export interface Ch { c: string; f: string; by: string; w: string; o: string }
export type Op = { k: 'set' | 'del'; id: string };

export const diffOps = core.diffOps as (from: Block[], to: Block[]) => Op[];
export const applyOps = core.applyOps as (b: Block[], ops: Op[], me: string, now: number, o?: { gone?: Run[]; trust?: boolean; all?: boolean }) => { blocks: Block[] };
export const toChars = core.toChars as (r: Run[]) => Ch[];
export const toRuns = core.toRuns as (c: Ch[]) => Run[];
export const textOf = core.textOf as (r: Run[]) => string;
export const match = core.match as (a: string, b: string) => number[];
export const mayHide = core.mayHide as (x: { by: string; w?: string; o?: string }, me: string) => boolean;
export const needsAi = core.needsAi as (text: string) => boolean;
export const openText = core.openText as (b: Block) => string;
export const subjectSpans = core.subjectSpans as (text: string, found?: string[], runs?: Run[]) => [number, number][];
export const byHand = core.byHand as (b: Block) => boolean;
export const FLAGS = core.FLAGS as string;
export const newId = () => { const a = crypto.getRandomValues(new Uint8Array(12)); return [...a].map((x) => (x % 36).toString(36)).join(''); };
