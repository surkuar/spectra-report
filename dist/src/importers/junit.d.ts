/**
 * JUnit XML importer — gives every framework (TestNG, pytest, Cucumber-JVM, Jest...)
 * basic support. Zero dependencies: a small tolerant XML parser is included.
 */
import type { RawRun } from '../types.js';
interface XmlNode {
    name: string;
    attrs: Record<string, string>;
    children: XmlNode[];
    text: string;
}
export declare function parseXml(xml: string): XmlNode;
/**
 * When and how long the run took, from the XML's own `timestamp` and `time` attributes:
 * the earliest suite timestamp is the start; the root `<testsuites time>` is the duration,
 * else the latest suite end minus the start, else a lone suite's time. Undefined parts mean
 * the file does not say (the caller falls back to import time and summed test durations).
 */
export declare function junitTiming(root: XmlNode): {
    startedAt?: Date;
    durationMs?: number;
};
export declare function importJUnit(xml: string, sourceName?: string): RawRun;
export {};
