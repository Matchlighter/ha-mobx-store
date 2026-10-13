import type { BaseHAMobXStore } from "./index";
import { HAEntity, HAEntityConfig } from "./model/entity";
import { HassEntity } from "home-assistant-js-websocket";
import { HADevice } from "./model/device";
import { HAArea } from "./model/area";
import { Constructor } from "type-fest";
import { HALabel } from "./model/label";

type HAPrimitive = number | string | boolean;
type SearchValue<T = string> = T | T[]
    | (T extends string ? RegExp : never)
    | (T extends { name: string } ? RegExp | string | string[] : never)
    | ((value: T) => boolean);

type ParsedSearchParameter = {
    domain?: SearchValue,
    name?: SearchValue,
    area?: SearchValue<HAArea>,
    device?: SearchValue<HADevice>,
    labels?: SearchValue[],
    attributes?: { [key: string]: SearchValue<HAPrimitive> },
    state?: SearchValue<HAPrimitive>,
}

export type SearchParameter = string | ((entity: HAEntityConfig) => boolean) | ParsedSearchParameter;

export class EntityPattern {
    constructor(pattern: SearchParameter) {
        if (pattern == "*") {
            this.parsed_logic = () => true;
        } else {
            if (typeof pattern == "string") {
                pattern = parsePatternString(pattern);
            }

            if (typeof pattern == "function") {
                this.parsed_logic = pattern;
            } else {
                const parsed = pattern as ParsedSearchParameter;
                this.parsed = parsed;
                this.parsed_logic = (ent: HAEntityConfig) => {
                    if (!this.match_value(ent.domain, parsed.domain)) {
                        return false;
                    }

                    if (parsed.name) {
                        const idSuffix = ent.entity_id?.split(".")[1];
                        const nameMatch = (ent.name && this.match_value(ent.name, parsed.name))
                            || (idSuffix && this.match_value(idSuffix, parsed.name));
                        if (!nameMatch) return false;
                    }

                    if (!this.match_value(ent.area, parsed.area)) {
                        return false;
                    }

                    if (!this.match_value(ent.device, parsed.device)) {
                        return false;
                    }

                    if (parsed.labels) {
                        const entityLabels = ent.labels?.map(l => l.name) ?? [];
                        // Each entry in parsed.labels must match at least one entity label (AND across groups)
                        for (const labelSearch of parsed.labels) {
                            if (!entityLabels.some(l => this.match_value(l, labelSearch))) {
                                return false;
                            }
                        }
                    }

                    for (const [key, value] of Object.entries(parsed.attributes ?? {})) {
                        if (!this.match_value(ent.state?.attributes[key], value)) {
                            return false;
                        }
                    }

                    if (!this.match_value(ent.state?.state, parsed.state)) {
                        return false;
                    }

                    return true;
                }
            }
        }
    }

    private parsed_logic: (ent: HAEntityConfig) => boolean;
    private parsed?: ParsedSearchParameter;

    // "domain.name" // name matches on ID or friendly_name
    // "domain.name[label|other_label]" // OR: has either label
    // "domain.name[label_a][label_b]" // AND: has both labels
    // "domain.name[attr=value][state=value]"
    // "domain.name[area=Living Room]"
    // "name[domain=light]"

    // { domain: , name: , labels: , attributes: { attr: }, area: , state: }
    //   Each component may be a value, an array, a regex, or a function
    //   labels is an array of SearchValues; each entry must match >= 1 entity label (AND across entries)
    // (entity) => boolean

    *entitities(store: BaseHAMobXStore, subset?: Iterable<HAEntityConfig>) {
        if (!subset) {
            subset = this.getIndexedSubset(store) ?? Object.values(store.get("entity"));
        }

        for (const entity of subset) {
            if (this.parsed_logic(entity)) {
                yield entity;
            }
        }
    }

    private getIndexedSubset(store: BaseHAMobXStore): Iterable<HAEntityConfig> | null {
        const index = store.entityIndex;
        if (!index || !this.parsed) return null;

        const candidates: Set<HAEntityConfig>[] = [];

        const collect = <T>(type: string, ctype?: Constructor<any>, search_term?: SearchValue<T>) => {
            search_term ??= this.parsed[type];
            if (search_term === undefined) return true; // No criteria for this type; ignore

            const indexMap = index.getIndex(type);
            if (!indexMap) return true; // No index for this type; ignore (we'll catch it on the full scan later)

            const matched = new Set<HAEntityConfig>();
            const search_terms = Array.isArray(search_term) ? search_term : [search_term];

            for (let search_term of search_terms) {
                if (ctype && search_term instanceof ctype) {
                    // If the search term in already an instance, we can directly look up the indexed entities without iterating over all index keys.
                    const ikey = search_term['__pk'] ?? search_term[`${type}_id`] ?? search_term['id'];
                    const set = indexMap.get(ikey);
                    if (set) for (const e of set) matched.add(e);
                } else if (!ctype && typeof search_term === "string") {
                    // Same direct-lookup shortcut as above, but for primitive string values (e.g. domain, name) that are indexed directly without needing to resolve an object first.
                    const set = indexMap.get(search_term);
                    if (set) for (const e of set) matched.add(e);
                } else {
                    for (const [id, entities] of indexMap) {
                        // If there's no constructor, the index is on a primitive value;
                        //   otherwise it's on an object and we need to resolve it first
                        const item = !ctype ? id : store.get(type as any, id);

                        if (this.match_value(item, search_term)) {
                            for (const e of entities) matched.add(e);
                        }
                    }
                }
            }

            if (matched.size == 0) return false;

            candidates.push(matched);
            return true;
        }

        if (!collect("domain")) return [];
        if (!collect("area", HAArea)) return [];
        if (!collect("device", HADevice)) return [];

        // Labels: each SearchValue in the array is AND'd.
        for (let label_pattern of this.parsed.labels ?? []) {
            if (!collect("label", HALabel, label_pattern)) return [];
        }

        if (candidates.length === 0) return null; // No indexed parameters, fallback to full scan
        if (candidates.length === 1) return candidates[0];

        // Intersect: start with the smallest set for efficiency
        candidates.sort((a, b) => a.size - b.size);
        const result = new Set<HAEntityConfig>();
        for (const e of candidates.shift()!) {
            if (candidates.every(s => s.has(e))) {
                result.add(e);
            }
        }
        return result;
    }

    matches(store: BaseHAMobXStore, entity: HAEntity | HassEntity | string) {
        let hae: HAEntityConfig;
        if (typeof entity === "string") {
            hae = store.get("entity", entity);
        } else if (entity instanceof HAEntity) {
            hae = entity.config;
        } else if (entity instanceof HAEntityConfig) {
            hae = entity;
        } else {
            hae = store.get("entity", entity.entity_id);
        }

        return this.parsed_logic(hae);
    }

    private match_value<T>(value: T, search: SearchValue<T>) {
        if (search === undefined || value === search) return true;
        if (value == null) return false;

        if (typeof search === "function") return (search as any)(value);

        const svalue = (typeof value === "object" && "name" in value) ? (value as any).name : value.toString();
        if (svalue === search) return true;
        if (svalue == null) return false;

        if (search instanceof RegExp) {
            return search.test(svalue);
        } else if (Array.isArray(search)) {
            return search.includes(svalue);
        }

        return false;
    }
}

function globToSearchValue(str: string): SearchValue<any> {
    if (str.includes("*")) {
        const escaped = str.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`^${escaped.replace(/\*/g, ".*")}$`, "i");
    }
    return str;
}

export function parsePatternString(pattern: string): ParsedSearchParameter {
    const result: ParsedSearchParameter = {};

    // Extract bracket sections
    const brackets: string[] = [];
    let base = pattern;
    const bracketRe = /\[([^\]]*)\]/g;
    let m: RegExpExecArray | null;
    while ((m = bracketRe.exec(pattern)) !== null) {
        brackets.push(m[1]);
    }
    base = pattern.replace(/\[.*$/, "").trim();

    // Parse base: "domain.name" or "name"
    if (base && base !== "*") {
        const dotIndex = base.indexOf(".");
        if (dotIndex !== -1) {
            const domainPart = base.substring(0, dotIndex);
            const namePart = base.substring(dotIndex + 1);
            if (domainPart && domainPart !== "*") {
                result.domain = globToSearchValue(domainPart);
            }
            if (namePart && namePart !== "*") {
                result.name = globToSearchValue(namePart);
            }
        } else {
            result.name = globToSearchValue(base);
        }
    }

    // Parse bracket filters
    for (const bracket of brackets) {
        const eqIndex = bracket.indexOf("=");
        if (eqIndex !== -1) {
            const key = bracket.substring(0, eqIndex).trim();
            const value = bracket.substring(eqIndex + 1).trim();
            switch (key) {
                case "domain":
                    result.domain = globToSearchValue(value);
                    break;
                case "area":
                    result.area = globToSearchValue(value);
                    break;
                case "device":
                    result.device = globToSearchValue(value);
                    break;
                case "state":
                    result.state = value;
                    break;
                default:
                    result.attributes ??= {};
                    result.attributes[key] = value;
                    break;
            }
        } else {
            // Bare values = label filter, pipe-separated = OR within group
            const labels = bracket.split("|").map(l => l.trim()).filter(Boolean);
            const labelSearch: SearchValue = labels.length === 1 ? globToSearchValue(labels[0]) : labels;
            result.labels ??= [];
            result.labels.push(labelSearch);
        }
    }

    return result;
}
