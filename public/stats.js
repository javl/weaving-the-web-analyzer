// Baseline-corrected run statistics, shared by results.html and history.html.
//
// A run consists of measured segments: baseline (B), reference (R) and site
// (S), in the order B R B S ... B. For every R and S segment the power of the
// baselines right before and after it is subtracted, which removes slow drift
// such as the chip warming up. What is left is the extra power the page
// caused; times its duration that is the extra energy of one page visit.
//
// Index = site extra energy / reference extra energy, per iteration. The
// reference page never changes, so the index stays comparable across days
// even if the Pi itself drifts.
(function (global) {
    // Two-sided 95% t critical values by degrees of freedom
    const T95 = [NaN, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
        2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086];

    function t95(df) {
        if (!(df >= 1)) return NaN;
        const d = Math.floor(df);
        if (d < T95.length) return T95[d];
        return d < 30 ? 2.05 : d < 60 ? 2.0 : 1.96;
    }

    // Mean with 95% confidence interval half-width (null when n < 2)
    function meanCI(values) {
        const v = values.filter(x => Number.isFinite(x));
        const n = v.length;
        if (n === 0) return null;
        const mean = v.reduce((a, b) => a + b, 0) / n;
        const sd = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
        const ci = n > 1 ? t95(n - 1) * sd / Math.sqrt(n) : null;
        return { n, mean, sd, ci, values: v };
    }

    // Difference a - b with 95% interval (Welch). significant = the
    // difference is larger than the noise of both runs.
    function compare(a, b) {
        if (!a || !b) return null;
        const diff = a.mean - b.mean;
        const pct = b.mean !== 0 ? diff / Math.abs(b.mean) * 100 : null;
        if (a.sd === null || b.sd === null) return { diff, pct, ci: null, ciPct: null, significant: null };
        const va = a.sd ** 2 / a.n, vb = b.sd ** 2 / b.n;
        const se = Math.sqrt(va + vb);
        const df = se === 0 ? a.n + b.n - 2 : (va + vb) ** 2 / (va ** 2 / (a.n - 1) + vb ** 2 / (b.n - 1));
        const ci = t95(df) * se;
        return {
            diff, pct, ci,
            ciPct: b.mean !== 0 ? ci / Math.abs(b.mean) * 100 : null,
            significant: Math.abs(diff) > ci,
        };
    }

    function median(values) {
        const v = values.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
        if (!v.length) return null;
        const m = Math.floor(v.length / 2);
        return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
    }

    // Returns null for runs from before segments were recorded
    function summarizeRun(run) {
        const segs = run.conditions && run.conditions.segments;
        if (!segs || !segs.length) return null;
        const stats = new Map((run.segment_stats || []).map(s => [s.segment, s]));

        const list = segs
            .map(s => {
                const st = stats.get(s.seq) || { n: 0, avg_mw: null, sd_mw: null };
                return {
                    ...s,
                    n: st.n,
                    avg_mw: st.avg_mw,
                    sd_mw: st.sd_mw,
                    seconds: (new Date(s.end) - new Date(s.start)) / 1000,
                };
            })
            .sort((a, b) => a.seq - b.seq);

        const baselines = list.filter(s => s.phase === 'baseline' && s.n > 0);
        for (let i = 0; i < list.length; i++) {
            const s = list[i];
            if (s.phase === 'baseline' || !s.n) continue;
            let before = null, after = null;
            for (let j = i - 1; j >= 0 && !before; j--) if (list[j].phase === 'baseline' && list[j].n) before = list[j];
            for (let j = i + 1; j < list.length && !after; j++) if (list[j].phase === 'baseline' && list[j].n) after = list[j];
            const around = [before, after].filter(Boolean);
            if (!around.length) continue;
            s.baseline_mw = around.reduce((a, b) => a + b.avg_mw, 0) / around.length;
            s.extra_mw = s.avg_mw - s.baseline_mw;
            s.extra_mj = s.extra_mw * s.seconds; // mW * s = mJ
        }

        const site = list.filter(s => s.phase === 'site' && s.extra_mj !== undefined);
        const reference = list.filter(s => s.phase === 'reference' && s.extra_mj !== undefined);

        const iterations = site.map(s => {
            const ref = reference.find(r => r.iteration === s.iteration);
            return {
                iteration: s.iteration,
                site: s,
                reference: ref || null,
                ratio: ref && ref.extra_mj > 0 ? s.extra_mj / ref.extra_mj : null,
            };
        });

        const temps = list.flatMap(s => [s.temp_start_c, s.temp_end_c]).filter(t => t !== null && t !== undefined);

        return {
            segments: list,
            iterations,
            siteEnergy: meanCI(site.map(s => s.extra_mj)),
            sitePower: meanCI(site.map(s => s.extra_mw)),
            siteSeconds: meanCI(site.map(s => s.seconds)),
            refEnergy: meanCI(reference.map(s => s.extra_mj)),
            index: meanCI(iterations.map(i => i.ratio).filter(r => r !== null)),
            baseline: meanCI(baselines.map(s => s.avg_mw)),
            baselineDrift: baselines.length > 1 ? baselines[baselines.length - 1].avg_mw - baselines[0].avg_mw : null,
            tempMin: temps.length ? Math.min(...temps) : null,
            tempMax: temps.length ? Math.max(...temps) : null,
        };
    }

    // Things that make a run less trustworthy
    function warnings(run, summary) {
        const out = [];
        const c = run.conditions || {};
        for (const snap of [c.start, c.end]) {
            if (snap && snap.throttled && snap.throttled !== '0x0') {
                out.push(`Pi reported throttling/undervoltage (throttled=${snap.throttled}).`);
                break;
            }
        }
        if (summary) {
            if (summary.tempMax !== null && summary.tempMax - summary.tempMin > 5) {
                out.push(`Temperature changed ${(summary.tempMax - summary.tempMin).toFixed(1)} °C during the run.`);
            }
            if (summary.refEnergy && summary.refEnergy.mean <= 0) {
                out.push('Reference page used no extra energy over the baseline: the index is meaningless.');
            }
            if (summary.siteEnergy && summary.index && summary.index.n < summary.siteEnergy.n) {
                out.push('Some iterations have no usable reference; the index uses fewer iterations.');
            }
        }
        const gov = c.start && c.start.cpu && c.start.cpu.governor;
        if (gov && gov !== 'performance') out.push(`CPU governor is "${gov}" instead of "performance".`);
        const wifi = c.start && c.start.wifi;
        if (wifi && wifi.signal_dbm < -75) out.push(`Weak wifi signal (${wifi.signal_dbm} dBm).`);
        if (wifi && wifi.power_save === 'on') out.push('Wifi power save is on: the radio dozes and wakes at random, adding noise of a few hundred mW. Run install.sh or: sudo iw dev wlan0 set power_save off');
        return out;
    }

    // "1.23 ± 0.05"
    function fmt(ci, digits = 2) {
        if (!ci) return '-';
        return ci.ci === null ? ci.mean.toFixed(digits) : `${ci.mean.toFixed(digits)} ± ${ci.ci.toFixed(digits)}`;
    }

    global.RunStats = { t95, meanCI, compare, median, summarizeRun, warnings, fmt };
})(window);
