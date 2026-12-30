// Runs JavaScript written by the connected agent against Premiere's UXP API.
// The manifest grants no network access, so this code cannot reach the internet.

function describe(value, depth = 0, seen = new Set()) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'function') return undefined;
    if (typeof value !== 'object') return value;
    if (seen.has(value)) return '[repeated]';
    if (depth > 8) return '[too deep]';
    seen.add(value);
    try {
        if (Array.isArray(value)) return value.map(item => describe(item, depth + 1, seen));
        if (value instanceof Error) return value.message;
        // Host objects keep their fields on the prototype, so JSON shows {}.
        if (typeof value.ticks === 'string') return { seconds: value.seconds, ticks: value.ticks };
        const proto = Object.getPrototypeOf(value);
        const plain = proto === null || Object.getPrototypeOf(proto) === null;
        const out = {};
        for (const key of Object.keys(value)) out[key] = describe(value[key], depth + 1, seen);
        if (!plain) {
            for (const key of ['name', 'guid', 'type', 'id', 'path']) {
                try {
                    const field = value[key];
                    if (field !== undefined && typeof field !== 'function') out[key] = typeof field === 'object' && field ? String(field) : field;
                } catch (_) { /* some getters throw on detached objects */ }
            }
            if (!Object.keys(out).length) return String(value);
        }
        return out;
    } finally { seen.delete(value); }
}

function makeEdit(project) {
    // One call is one undo step. Actions are built inside lockedAccess, which
    // 26.3 made mandatory, and before the transaction opens, so a mistake while
    // building them leaves the project untouched.
    return function edit(label, build) {
        if (!project) throw new Error('Open a project first.');
        if (typeof label !== 'string' || typeof build !== 'function') throw new Error('Use edit("Undo label", () => [actions]).');
        let done = false;
        let failure = null;
        project.lockedAccess(() => {
            try {
                const built = build();
                if (built && typeof built.then === 'function') throw new Error('The edit() callback must not be async. Await everything first, then build the actions.');
                const actions = (Array.isArray(built) ? built : [built]).filter(Boolean);
                if (!actions.length) throw new Error('edit() returned no actions, so nothing was changed.');
                done = project.executeTransaction(compound => {
                    for (const action of actions) {
                        if (compound.addAction(action) === false) failure = failure || new Error('Premiere refused one of the actions.');
                    }
                }, label);
            } catch (error) { failure = error; }
        });
        if (failure) throw failure;
        if (done === false) throw new Error(`Premiere did not apply "${label}".`);
        return true;
    };
}

async function runCode(code, ppro) {
    const logs = [];
    const log = (...parts) => {
        if (logs.length < 200) logs.push(parts.map(part => typeof part === 'string' ? part : JSON.stringify(describe(part))).join(' ').slice(0, 2000));
    };
    try {
        const project = await ppro.Project.getActiveProject();
        const sequence = project ? await project.getActiveSequence() : null;
        const run = new Function('ppro', 'project', 'sequence', 'edit', 'log', `"use strict"; return (async () => {\n${code}\n})();`);
        const value = await run(ppro, project, sequence, makeEdit(project), log);
        return { success: true, result: describe(value), logs };
    } catch (error) {
        return { success: false, error: (error && error.message) || String(error), logs };
    }
}

module.exports = { runCode, describe };
