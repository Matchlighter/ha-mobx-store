import { HAMobXStore } from "src";
import { HAEntity, HAEntityConfig } from "./model/entity";
import { HassEntity } from "home-assistant-js-websocket";
import { HADevice } from "./model/device";

type HAPrimitive = number | string | boolean;
type SearchValue<T = string> = T | T[] | RegExp | ((value: any) => boolean);

type ParsedSearchParameter = {
    domain?: SearchValue,
    name?: SearchValue,
    area?: SearchValue,
    device?: SearchValue | HADevice,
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
                    if (parsed.domain && !this.match_value(ent.domain, parsed.domain)) {
                        return false;
                    }

                    if (parsed.name) {
                        const idSuffix = ent.entity_id?.split(".")[1];
                        const nameMatch = (ent.name && this.match_value(ent.name, parsed.name))
                            || (idSuffix && this.match_value(idSuffix, parsed.name));
                        if (!nameMatch) return false;
                    }

                    if (parsed.area) {
                        const areaName = ent.area?.name;
                        if (!areaName || !this.match_value(areaName, parsed.area)) {
                            return false;
                        }
                    }

                    if (parsed.device) {
                        const device = ent.device;
                        if (parsed.device instanceof HADevice) {
                            if (device !== parsed.device) return false;
                        } else {
                            const deviceName = device?.name;
                            if (!deviceName || !this.match_value(deviceName, parsed.device)) {
                                return false;
                            }
                        }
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

                    if (parsed.attributes) {
                        for (const [key, value] of Object.entries(parsed.attributes)) {
                            if (!this.match_value(ent.state?.attributes[key], value)) {
                                return false;
                            }
                        }
                    }

                    if (parsed.state && !this.match_value(ent.state?.state, parsed.state)) {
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

    *entitities(store: HAMobXStore, subset?: Iterable<HAEntityConfig>) {
        if (!subset) {
            subset = this.getIndexedSubset(store) ?? Object.values(store.get("entity"));
        }

        for (const entity of subset) {
            if (this.parsed_logic(entity)) {
                yield entity;
            }
        }
    }

    private getIndexedSubset(store: HAMobXStore): Iterable<HAEntityConfig> | null {
        const index = store.entityIndex;
        if (!index || !this.parsed) return null;

        const candidates: Set<HAEntityConfig>[] = [];

        // domain keys are the domain string itself; match directly
        if (this.parsed.domain) {
            const indexMap = index.getIndex("domain");
            if (indexMap) {
                const matched = new Set<HAEntityConfig>();
                for (const [key, entities] of indexMap) {
                    if (this.match_value(key, this.parsed.domain)) {
                        for (const e of entities) matched.add(e);
                    }
                }

                if (matched.size == 0) return [];
                candidates.push(matched);
            }
        }

        // area keys are area_id; resolve to area name before matching
        if (this.parsed.area) {
            const indexMap = index.getIndex("area");
            if (indexMap) {
                const matched = new Set<HAEntityConfig>();
                for (const [areaId, entities] of indexMap) {
                    const areaName = store.get("area", areaId)?.name;
                    if (areaName && this.match_value(areaName, this.parsed.area)) {
                        for (const e of entities) matched.add(e);
                    }
                }

                if (matched.size == 0) return [];
                candidates.push(matched);
            }
        }

        // device keys are device_id; resolve to device name before matching
        if (this.parsed.device) {
            const indexMap = index.getIndex("device");
            if (indexMap) {
                const matched = new Set<HAEntityConfig>();
                if (this.parsed.device instanceof HADevice) {
                    const deviceEntities = indexMap.get(this.parsed.device.id);
                    if (deviceEntities) {
                        for (const e of deviceEntities) matched.add(e);
                    }
                } else {
                    for (const [deviceId, entities] of indexMap) {
                        const deviceName = store.get("device", deviceId)?.name;
                        if (deviceName && this.match_value(deviceName, this.parsed.device)) {
                            for (const e of entities) matched.add(e);
                        }
                    }
                }

                if (matched.size == 0) return [];
                candidates.push(matched);
            }
        }

        // Labels: each SearchValue in the array is AND'd.
        // label keys are label_id; resolve to label name before matching.
        if (this.parsed.labels?.length) {
            const labelIndex = index.getIndex("label");
            if (labelIndex) {
                for (const labelSearch of this.parsed.labels) {
                    const matched = new Set<HAEntityConfig>();
                    for (const [labelId, entities] of labelIndex) {
                        const labelName = store.get("label", labelId)?.name;
                        if (labelName && this.match_value(labelName, labelSearch)) {
                            for (const e of entities) matched.add(e);
                        }
                    }

                    if (matched.size == 0) return [];
                    candidates.push(matched);
                }
            }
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

    matches(store: HAMobXStore, entity: HAEntity | HassEntity | string) {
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

    private match_value<T extends HAPrimitive>(value: T, search: SearchValue<T>) {
        if (typeof search === "function") {
            return search(value);
        } else if (search instanceof RegExp) {
            return search.test(value.toString());
        } else if (Array.isArray(search)) {
            return search.includes(value);
        } else {
            return value === search;
        }
    }
}

function globToSearchValue(str: string): SearchValue {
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
