const STORAGE_KEY = "dailySongs";
const ALBUMS_KEY = "albums";
const LEGACY_COVERS_KEY = "albumCoverOverrides";

const DAY_MS = 86400000;
const ROLLING_DAYS = 7;
const MAX_TIED_NAMES = 3;
const MODAL_LAYERS = new Set(["albumModal", "confirm", "move"]);

const norm = str => (str == null ? "" : String(str)).trim().toLowerCase();

const clean = str => (str == null ? "" : String(str)).trim();

const pad2 = n => String(n).padStart(2, "0");

const isoFromParts = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;

const todayISO = () => {
  const now = new Date();
  return isoFromParts(now.getFullYear(), now.getMonth() + 1, now.getDate());
};

const parseLocal = iso => new Date(iso + "T00:00:00");

const yearOf = iso => iso.slice(0, 4);

const monthOf = iso => iso.slice(0, 7);

const dayNumber = iso => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};

const isoFromDayNumber = n => new Date(n * DAY_MS).toISOString().slice(0, 10);

const shiftMonth = (monthKey, delta) => {
  const [y, m] = monthKey.split("-").map(Number);
  return monthOf(new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString());
};

const byDate = (a, b) => a.date.localeCompare(b.date);

const average = numbers => Math.round(numbers.reduce((sum, n) => sum + n, 0) / numbers.length);

// A song's release year as a number
const releaseYear = entry => parseInt(entry.year, 10) || 0;

// Artists a song counts towards
const entryArtists = entry => {
  if (entry.canonArtists && entry.canonArtists.length) return entry.canonArtists;
  return entry.artist ? [entry.artist] : [];
};

const artistNames = entries => entries.flatMap(entryArtists);

// Every name attached to a song
const everyArtist = entry =>
  [entry.artist, entry.featuring, ...(entry.canonArtists || [])].filter(Boolean);

const newAlbumId = () => "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// A new album starts out as a copy of the song that created it
const albumFromSong = entry => ({
  id: newAlbumId(),
  name: clean(entry.album),
  artist: clean(entry.artist),
  year: clean(entry.year),
  cover: clean(entry.albumArt),
});

const tally = list => {
  const counts = new Map();
  list.forEach(item => {
    if (item) counts.set(item, (counts.get(item) || 0) + 1);
  });
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
};

const mostCommon = list => {
  const [first] = tally(list);
  return first ? first.name : "";
};

const topTied = (stats, { tieBreak, nameOf = name => name } = {}) => {
  if (!stats.length) return { names: [], more: 0, count: 0 };
  let tied = stats.filter(s => s.count === stats[0].count);
  if (tieBreak && tied.length > 1) {
    const best = Math.max(...tied.map(s => tieBreak(s.name)));
    tied = tied.filter(s => tieBreak(s.name) === best);
  }
  const names = tied.map(s => nameOf(s.name)).filter(Boolean);
  return {
    names: names.slice(0, MAX_TIED_NAMES),
    more: Math.max(0, names.length - MAX_TIED_NAMES),
    count: stats[0].count,
  };
};

// Storage helpers
const readStore = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    console.error(`Failed to read "${key}" from localStorage:`, e);
    return fallback;
  }
};

const writeStore = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.error(`Failed to write "${key}" to localStorage:`, e);
    return false;
  }
};

const isRecord = value => !!value && typeof value === "object" && !Array.isArray(value);

// Drop anything that isn't usable
const validEntries = list => (Array.isArray(list) ? list : []).filter(e => isRecord(e) && /^\d{4}-\d{2}-\d{2}$/.test(e.date));

const validAlbums = list => (Array.isArray(list) ? list : []).filter(a => isRecord(a) && a.id && clean(a.name));

const cssMs = (name, fallback) =>
  parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || fallback;

// App
const app = Vue.createApp({
  data() {
    const thisYear = new Date().getFullYear();
    return {
      today: todayISO(),
      entries: [],
      albums: [],
      activeTab: "log",

      // Form
      form: this.createEmptyForm(),
      canonFormInput: "",
      notice: null,
      pendingDate: null,
      moveDialog: null,

      // Open/closed state for dropdowns
      layers: { artist: "", feat: "", album: "", canon: "", data: "", albumModal: "", confirm: "", move: "" },

      // Year list
      selectedYear: thisYear,
      openMonths: {},
      renderedMonths: {},

      // Stats
      statsMode: "year",
      statsYear: thisYear,
      selectedStatYear: null,
      selectedArtist: null,
      breakdownOpen: true,
      rollingHover: null,

      // Album modal
      albumModal: null,
      albumCoverCustomInput: "",
      albumCoverPickerOpen: false,
      albumEditingField: null,
      albumEditValue: "",
    };
  },

  created() {
    this.timers = {};
  },

  mounted() {
    this.adoptData(readStore(STORAGE_KEY, []), readStore(ALBUMS_KEY, null), readStore(LEGACY_COVERS_KEY, {}));
    try {
      localStorage.removeItem(LEGACY_COVERS_KEY);
    } catch (e) {
      // Nothing to clean up
    }

    this.loadFormForDate(this.today);
    this.$nextTick(() => {
      this.placeMarkers();
      this.scrollToToday();
    });

    // First measurement runs before the page has its final layout, measure once more
    window.addEventListener("resize", this.placeMarkers);
    window.addEventListener("load", this.placeMarkers);
    if (window.ResizeObserver) {
      this.tabsObserver = new ResizeObserver(this.placeMarkers);
      this.tabsObserver.observe(this.$refs.mainTabs);
    }
  },

  beforeUnmount() {
    window.removeEventListener("resize", this.placeMarkers);
    window.removeEventListener("load", this.placeMarkers);
    if (this.tabsObserver) this.tabsObserver.disconnect();
    Object.values(this.timers).forEach(clearTimeout);
  },

  watch: {
    activeTab(tab) {
      this.$nextTick(() => {
        this.moveMarker("mainTabs", true);
        this.moveMarker("scopeTabs", false);
        if (tab === "stats") this.scrollYearsToNewest();
        if (tab === "log") this.scrollToDate(this.form.date, false);
      });
    },

    statsScope() {
      this.rollingHover = null;
      this.selectedStatYear = null;
      this.selectedArtist = null;
      this.$nextTick(() => {
        this.moveMarker("scopeTabs", true);
        this.scrollYearsToNewest();
      });
    },
  },

  computed: {
    // Year list
    monthGroups() {
      const byDay = new Map(this.entries.map(e => [e.date, e]));
      const groups = [];
      for (let m = 1; m <= 12; m++) {
        const first = isoFromParts(this.selectedYear, m, 1);
        const days = [];
        const daysInMonth = new Date(this.selectedYear, m, 0).getDate();
        for (let d = 1; d <= daysInMonth; d++) {
          const date = isoFromParts(this.selectedYear, m, d);
          days.push({ date, entry: byDay.get(date) || null });
        }
        groups.push({
          key: monthOf(first),
          label: parseLocal(first).toLocaleDateString(undefined, { month: "long" }),
          days,
          filledCount: days.filter(day => day.entry).length,
        });
      }
      return groups;
    },

    // Form
    savedEntry() {
      return this.entries.find(e => e.date === this.form.date) || null;
    },

    hasUnsavedChanges() {
      const shape = o => [
        o.song, o.artist, o.featuring, o.album, o.year, o.albumArt,
        (o.canonArtists || []).join("\u0001"),
      ].map(v => (v == null ? "" : String(v))).join("\u0000");
      return shape(this.savedEntry || {}) !== shape(this.form);
    },

    albumById() {
      return new Map(this.albums.map(a => [a.id, a]));
    },

    // How often each album is used by which artists
    albumUsage() {
      const usage = new Map();
      this.entries.forEach(e => {
        if (!e.albumId) return;
        if (!usage.has(e.albumId)) usage.set(e.albumId, { count: 0, artists: new Set() });
        const u = usage.get(e.albumId);
        u.count++;
        u.artists.add(norm(e.artist));
      });
      return usage;
    },

    // All artists by most used
    rankedArtists() {
      return tally(this.entries.flatMap(everyArtist))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .map(a => a.name);
    },

    filteredArtists() {
      return this.matchArtists(this.form.artist);
    },

    filteredFeat() {
      return this.matchArtists(this.form.featuring);
    },

    filteredCanon() {
      return norm(this.canonFormInput) ? this.matchArtists(this.canonFormInput) : [];
    },

    filteredAlbums() {
      const artist = norm(this.form.artist);
      if (!artist) return [];
      const input = norm(this.form.album);
      const rows = this.albums.map(a => {
        const usage = this.albumUsage.get(a.id);
        return {
          id: a.id,
          name: a.name,
          artist: a.artist,
          count: usage ? usage.count : 0,
          related: norm(a.artist) === artist || !!(usage && usage.artists.has(artist)),
          showArtist: !!a.artist && norm(a.artist) !== artist,
        };
      });
      const matches = input
        ? rows.filter(r => norm(r.name).includes(input))
        : rows.filter(r => r.related);
      return matches.sort((a, b) =>
        (b.related - a.related) || (b.count - a.count) || a.name.localeCompare(b.name)
      );
    },

    allTime() {
      return this.statsMode === "all";
    },

    statsScope() {
      return this.allTime ? "all" : String(this.statsYear);
    },

    statsEntries() {
      if (this.allTime) return this.entries;
      const prefix = this.statsYear + "-";
      return this.entries.filter(e => e.date.startsWith(prefix));
    },

    datedEntries() {
      return this.statsEntries
        .map(entry => ({ entry, year: releaseYear(entry) }))
        .filter(x => x.year)
        .sort((a, b) => a.year - b.year || byDate(a.entry, b.entry));
    },

    // Stats breakdown charts
    artistStats() {
      const stats = tally(artistNames(this.statsEntries));

      if (this.selectedArtist) {
        return stats.map(a => ({ ...a, dimmed: a.name !== this.selectedArtist }));
      }
      if (this.selectedStatYear) {
        const active = new Set(artistNames(
          this.statsEntries.filter(e => String(releaseYear(e)) === this.selectedStatYear)
        ));
        return stats.map(a => ({ ...a, dimmed: !active.has(a.name) }));
      }
      return stats.map(a => ({ ...a, dimmed: false }));
    },

    yearBarStats() {
      const dated = this.datedEntries;
      if (!dated.length) return [];
      const counts = new Map(tally(dated.map(x => x.year)).map(s => [s.name, s.count]));

      // Years selected artist has songs from
      const artistYears = this.selectedArtist
        ? new Set(dated.filter(x => entryArtists(x.entry).includes(this.selectedArtist)).map(x => x.year))
        : null;

      const bars = [];
      for (let y = dated[0].year; y <= dated[dated.length - 1].year; y++) {
        const name = String(y);
        const selected = !artistYears && name === this.selectedStatYear;
        const dimmed = artistYears ? !artistYears.has(y) : !!this.selectedStatYear && !selected;
        bars.push({ name, count: counts.get(y) || 0, selected, dimmed });
      }
      return bars;
    },

    maxYearCount() {
      return Math.max(...this.yearBarStats.map(y => y.count), 1);
    },

    albumGridStats() {
      const rows = new Map();
      this.statsEntries.forEach(e => {
        const album = this.albumById.get(e.albumId);
        if (!album) return;
        if (!rows.has(album.id)) rows.set(album.id, { album, count: 0, artists: new Set(), years: new Set() });
        const row = rows.get(album.id);
        row.count++;
        entryArtists(e).forEach(name => row.artists.add(name));
        row.years.add(String(releaseYear(e)));
      });

      return [...rows.values()]
        .map(({ album, count, artists, years }) => {
          let dimmed = false;
          if (this.selectedArtist) dimmed = !artists.has(this.selectedArtist);
          else if (this.selectedStatYear) dimmed = !years.has(this.selectedStatYear);
          return { id: album.id, name: album.name, artist: album.artist, cover: album.cover, count, dimmed };
        })
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    },

    // Decades stats
    decadeStats() {
      const dated = this.datedEntries;
      if (!dated.length) return null;

      const decadeOf = year => Math.floor(year / 10) * 10;
      const counts = new Map(tally(dated.map(x => decadeOf(x.year))).map(s => [s.name, s.count]));
      const rows = [];
      for (let d = decadeOf(dated[0].year); d <= decadeOf(dated[dated.length - 1].year); d += 10) {
        rows.push({ name: d + "s", count: counts.get(d) || 0 });
      }

      const extreme = (label, { entry, year }) =>
        ({ label, year, song: entry.song, artist: entry.artist, featuring: entry.featuring });
      return {
        rows,
        max: Math.max(...rows.map(r => r.count)),
        extremes: [extreme("Oldest", dated[0]), extreme("Newest", dated[dated.length - 1])],
        average: average(dated.map(x => x.year)),
        topYear: topTied(tally(dated.map(x => String(x.year)))),
      };
    },

    // Variety stats
    varietyStats() {
      const sorted = [...this.statsEntries].sort(byDate);
      const days = sorted.map(e => dayNumber(e.date));
      const range = (start, end) => start === end
        ? this.formatShort(start, this.allTime)
        : `${this.formatShort(start, this.allTime)} to ${this.formatShort(end, this.allTime)}`;

      // Longest run of consecutive days featuring one artist
      const runs = new Map();
      let sameArtist = null;
      sorted.forEach((e, i) => {
        entryArtists(e).forEach(name => {
          const prev = runs.get(name);
          const run = prev && prev.lastDay === days[i] - 1
            ? { ...prev, len: prev.len + 1, lastDay: days[i], end: e.date }
            : { name, len: 1, lastDay: days[i], start: e.date, end: e.date };
          runs.set(name, run);
          if (!sameArtist || run.len > sameArtist.len) sameArtist = run;
        });
      });

      // Longest run of consecutive days where no artist appears twice
      let unique = null;
      let windowStart = 0;
      const lastSeen = new Map();
      sorted.forEach((e, i) => {
        if (i > 0 && days[i] !== days[i - 1] + 1) windowStart = i;
        new Set(everyArtist(e).map(norm)).forEach(name => {
          if (lastSeen.has(name) && lastSeen.get(name) >= windowStart) windowStart = lastSeen.get(name) + 1;
          lastSeen.set(name, i);
        });
        const len = i - windowStart + 1;
        if (!unique || len > unique.len) unique = { len, start: sorted[windowStart].date, end: e.date };
      });

      // Longest stretch of back-to-back release years that each have at least one song
      let yearStreak = null;
      let streakStart = null;
      [...new Set(this.datedEntries.map(x => x.year))].forEach((year, i, years) => {
        if (i === 0 || year !== years[i - 1] + 1) streakStart = year;
        const len = year - streakStart + 1;
        if (!yearStreak || len > yearStreak.len) {
          yearStreak = { len, range: streakStart === year ? String(year) : `${streakStart} to ${year}` };
        }
      });

      return {
        sameArtist: sameArtist && { ...sameArtist, range: range(sameArtist.start, sameArtist.end) },
        unique: unique && { ...unique, range: range(unique.start, unique.end) },
        yearStreak,
        uniqueArtists: new Set(artistNames(sorted)).size,
        uniqueAlbums: new Set(sorted.map(e => e.albumId).filter(Boolean)).size,
      };
    },

    // Average release year of the songs logged in the 7 days ending on each logged day
    rollingStats() {
      const logged = this.statsEntries
        .filter(releaseYear)
        .sort(byDate)
        .map(e => ({ date: e.date, day: dayNumber(e.date), year: releaseYear(e) }));
      if (logged.length < 2) return null;
      const firstDay = logged[0].day;
      const lastDay = logged[logged.length - 1].day;

      const x0 = this.allTime ? firstDay : dayNumber(isoFromParts(this.statsYear, 1, 1));
      const x1 = this.allTime ? Math.max(lastDay, x0 + 1) : dayNumber(isoFromParts(this.statsYear, 12, 31));
      const xOf = day => (day - x0) / (x1 - x0) * 100;

      let windowStart = 0;
      let sum = 0;
      const points = logged.map((p, i) => {
        sum += p.year;
        while (logged[windowStart].day <= p.day - ROLLING_DAYS) {
          sum -= logged[windowStart].year;
          windowStart++;
        }
        return {
          date: p.date,
          day: p.day,
          avg: sum / (i - windowStart + 1),
          from: isoFromDayNumber(Math.max(p.day - ROLLING_DAYS + 1, this.allTime ? firstDay : x0)),
          x: xOf(p.day),
        };
      });

      const low = Math.min(...points.map(p => p.avg));
      const high = Math.max(...points.map(p => p.avg));
      const step = [5, 10, 20, 25, 50].find(s => Math.ceil(high / s) - Math.floor(low / s) <= 5) || 100;
      const y0 = Math.floor(low / step) * step;
      const y1 = Math.max(Math.ceil(high / step) * step, y0 + step);
      const yOf = year => (y1 - year) / (y1 - y0) * 100;
      points.forEach(p => { p.y = yOf(p.avg); });

      const joinedToPrev = i => i > 0 && points[i].day - points[i - 1].day <= ROLLING_DAYS;
      const path = points.map((p, i) => {
        const alone = !joinedToPrev(i) && (i === points.length - 1 || !joinedToPrev(i + 1));
        return (joinedToPrev(i) ? "L" : "M") + p.x.toFixed(3) + " " + p.y.toFixed(3) + (alone ? "l0.01 0" : "");
      }).join("");

      const yTicks = [];
      for (let y = y0; y <= y1; y += step) yTicks.push({ label: String(y), y: yOf(y) });

      const xTicks = [];
      if (this.allTime) {
        const firstYear = Number(yearOf(points[0].date));
        const lastYear = Number(yearOf(points[points.length - 1].date));
        const every = Math.ceil((lastYear - firstYear + 1) / 12);
        for (let y = firstYear; y <= lastYear; y += every) {
          xTicks.push({ label: String(y), x: Math.max(0, xOf(dayNumber(isoFromParts(y, 1, 1)))) });
        }
      } else {
        for (let m = 1; m <= 12; m++) {
          const first = isoFromParts(this.statsYear, m, 1);
          xTicks.push({ label: this.formatMonth(first), x: xOf(dayNumber(first)) });
        }
      }

      return { points, path, yTicks, xTicks, low: Math.round(low), high: Math.round(high) };
    },

    rollingPoint() {
      if (this.rollingHover == null || !this.rollingStats) return null;
      return this.rollingStats.points[this.rollingHover] || null;
    },

    // Month-by-month stats
    monthTallies() {
      const artists = new Map();
      const albums = new Map();
      const years = new Map();
      const newArtists = new Map();
      const seen = new Set();
      const bump = (map, month, name) => {
        if (!name) return;
        if (!map.has(month)) map.set(month, new Map());
        map.get(month).set(name, (map.get(month).get(name) || 0) + 1);
      };
      [...this.entries].sort(byDate).forEach(e => {
        const month = monthOf(e.date);
        bump(albums, month, e.albumId);
        bump(years, month, String(releaseYear(e) || ""));
        entryArtists(e).forEach(name => {
          bump(artists, month, name);
          if (seen.has(name)) return;
          seen.add(name);
          newArtists.set(month, (newArtists.get(month) || 0) + 1);
        });
      });
      return { artists, albums, years, newArtists };
    },

    monthStats() {
      const tallies = this.monthTallies;
      const months = [...new Set(this.statsEntries.map(e => monthOf(e.date)))].sort();

      return months.map(month => {
        const neighbours = [shiftMonth(month, -1), shiftMonth(month, 1)];
        // Settle ties
        const top = (perMonth, nameOf) => {
          const counts = perMonth.get(month) || new Map();
          const stats = [...counts.entries()]
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count);
          const nearby = name => neighbours.reduce(
            (sum, key) => sum + ((perMonth.get(key) && perMonth.get(key).get(name)) || 0), 0);
          return topTied(stats, { tieBreak: nearby, nameOf });
        };
        const years = this.statsEntries
          .filter(e => monthOf(e.date) === month)
          .map(releaseYear)
          .filter(Boolean);
        return {
          key: month,
          label: parseLocal(month + "-01").toLocaleDateString(undefined, this.allTime
            ? { month: "short", year: "numeric" }
            : { month: "long" }),
          tops: [
            top(tallies.artists),
            top(tallies.albums, id => (this.albumById.get(id) || {}).name),
            top(tallies.years),
          ],
          averageYear: years.length ? average(years) : "",
          newArtists: tallies.newArtists.get(month) || 0,
        };
      });
    },

    // Repeat stats
    repeatStats() {
      const songs = new Map();
      const artists = new Map();
      const albums = new Map();
      const add = (map, key, name, by, year) => {
        if (!map.has(key)) map.set(key, { key, name, by, years: new Set() });
        map.get(key).years.add(year);
      };
      this.entries.forEach(e => {
        const year = yearOf(e.date);
        add(songs, norm(e.song) + "\u0000" + norm(e.artist), e.song, e.artist, year);
        entryArtists(e).forEach(name => add(artists, name, name, "", year));
        const album = this.albumById.get(e.albumId);
        if (album) add(albums, album.id, album.name, album.artist, year);
      });
      const repeated = map => [...map.values()]
        .filter(r => r.years.size > 1)
        .map(r => ({ ...r, years: [...r.years].sort() }))
        .sort((a, b) => b.years.length - a.years.length || a.name.localeCompare(b.name));
      return [
        { title: "Songs", rows: repeated(songs) },
        { title: "Artists", rows: repeated(artists) },
        { title: "Albums", rows: repeated(albums) },
      ];
    },

    // Album modal
    albumDetailData() {
      const album = this.albumById.get(this.albumModal);
      if (!album) return null;
      const songs = this.entries.filter(e => e.albumId === album.id).sort(byDate);
      return {
        ...album,
        songs,
        artists: tally(artistNames(songs)),
        covers: [...new Set([album.cover, ...songs.map(s => s.albumArt)].filter(Boolean))],
        // Only show song artists if differing from album artist
        showSongArtists: songs.some(s => norm(s.artist) !== norm(album.artist)),
      };
    },
  },

  methods: {
    // Formatting
    formatMonth(date) {
      return parseLocal(date).toLocaleDateString(undefined, { month: "short" });
    },

    formatDay(date) {
      return parseLocal(date).getDate();
    },

    formatShort(date, withYear) {
      const options = { month: "short", day: "numeric" };
      if (withYear) options.year = "numeric";
      return parseLocal(date).toLocaleDateString(undefined, options);
    },

    plural(count, word) {
      return `${count} ${count === 1 ? word : word + "s"}`;
    },

    // Form
    createEmptyForm(date) {
      return {
        date: date || todayISO(),
        song: "",
        artist: "",
        featuring: "",
        album: "",
        albumId: null,
        year: "",
        albumArt: "",
        canonArtists: [],
      };
    },

    loadFormForDate(date) {
      const saved = this.entries.find(e => e.date === date);
      this.form = {
        ...this.createEmptyForm(date),
        ...saved,
        canonArtists: [...((saved && saved.canonArtists) || [])],
      };
      this.canonFormInput = "";
    },

    setNotice(text, kind = "ok") {
      clearTimeout(this.timers.notice);
      this.notice = { text, kind };
      this.timers.notice = setTimeout(() => { this.notice = null; }, kind === "error" ? 6000 : 3000);
    },

    matchArtists(text) {
      const input = norm(text);
      if (!input) return this.rankedArtists;
      return this.rankedArtists.filter(a => norm(a).includes(input));
    },

    // Layers
    openLayer(name) {
      clearTimeout(this.timers[name]);
      this.layers[name] = "is-open";
    },

    openModalLayer(name) {
      clearTimeout(this.timers[name]);
      this.layers[name] = "";
      this.$nextTick(() => {
        void document.body.offsetWidth;
        this.layers[name] = "is-open";
      });
    },

    closeLayer(name, done) {
      clearTimeout(this.timers[name]);
      const finish = () => {
        this.layers[name] = "";
        if (done) done();
      };
      if (this.layers[name] !== "is-open") {
        finish();
        return;
      }
      this.layers[name] = "is-closing";
      const variable = MODAL_LAYERS.has(name) ? "--modal-close-dur" : "--dropdown-close-dur";
      this.timers[name] = setTimeout(finish, cssMs(variable, 150));
    },

    toggleLayer(name) {
      if (this.layers[name] === "is-open") this.closeLayer(name);
      else this.openLayer(name);
    },

    moveMarker(refName, animate) {
      const bar = this.$refs[refName];
      if (!bar) return;
      const pill = bar.querySelector(".t-tabs-pill");
      const tab = bar.querySelector('[aria-selected="true"]');
      if (!pill || !tab) return;
      const transition = pill.style.transition;
      if (!animate) pill.style.transition = "none";
      pill.style.transform = `translateX(${tab.offsetLeft}px)`;
      pill.style.width = `${tab.offsetWidth}px`;
      if (!animate) {
        void pill.offsetWidth;
        pill.style.transition = transition;
      }
    },

    placeMarkers() {
      this.moveMarker("mainTabs", false);
      this.moveMarker("scopeTabs", false);
    },

    // Storage
    persist() {
      const saved = [writeStore(STORAGE_KEY, this.entries), writeStore(ALBUMS_KEY, this.albums)];
      if (saved.includes(false)) {
        this.setNotice("Couldn't save to this browser's storage. Export your data to keep it.", "error");
      }
    },

    adoptData(entries, albums, legacyCovers) {
      this.entries = validEntries(entries);
      this.albums = Array.isArray(albums)
        ? validAlbums(albums)
        : this.albumsFromEntries(this.entries, isRecord(legacyCovers) ? legacyCovers : {});
      this.reconcileAlbums();
      this.persist();
    },

    albumsFromEntries(entries, coverOverrides) {
      const groups = new Map();
      entries.forEach(e => {
        const key = norm(e.album);
        if (!key) return;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(e);
      });
      return [...groups.values()].map(songs => {
        const album = albumFromSong({
          album: mostCommon(songs.map(e => clean(e.album))),
          artist: mostCommon(songs.map(e => e.artist)),
          year: mostCommon(songs.map(e => clean(e.year))),
          albumArt: songs.map(e => coverOverrides[e.album]).find(Boolean) || mostCommon(songs.map(e => e.albumArt)),
        });
        songs.forEach(e => { e.albumId = album.id; });
        return album;
      });
    },

    findAlbum(name, artist, albumId) {
      const key = norm(name);
      if (!key) return null;
      const linked = this.albumById.get(albumId);
      if (linked && norm(linked.name) === key) return linked;
      const sameName = this.albums.filter(a => norm(a.name) === key);
      const artistKey = norm(artist);
      return sameName.find(a => norm(a.artist) === artistKey)
        || sameName.find(a => this.entries.some(e => e.albumId === a.id && norm(e.artist) === artistKey))
        || null;
    },

    linkAlbum(entry) {
      if (!norm(entry.album)) {
        entry.albumId = null;
        return;
      }
      let album = this.findAlbum(entry.album, entry.artist, entry.albumId);
      if (!album) {
        album = albumFromSong(entry);
        this.albums.push(album);
      }
      entry.albumId = album.id;
      entry.album = album.name;
    },

    reconcileAlbums() {
      this.entries.forEach(this.linkAlbum);
      this.pruneAlbums();
    },

    pruneAlbums() {
      const used = new Set(this.entries.map(e => e.albumId).filter(Boolean));
      this.albums = this.albums.filter(a => used.has(a.id));
    },

    // Switch days
    onDateInput(event) {
      const date = event.target.value;
      event.target.value = this.form.date;
      this.requestDateChange(date);
    },

    requestDateChange(date) {
      if (!date || date === this.form.date) return;
      if (this.hasUnsavedChanges) {
        this.pendingDate = date;
        this.openModalLayer("confirm");
      } else {
        this.loadFormForDate(date);
      }
    },

    confirmDiscard() {
      if (this.pendingDate) this.loadFormForDate(this.pendingDate);
      this.closeConfirm();
    },

    closeConfirm() {
      this.closeLayer("confirm", () => { this.pendingDate = null; });
    },

    // Year list
    toggleMonth(key) {
      this.renderedMonths[key] = true;
      this.openMonths[key] = !this.openMonths[key];
    },

    scrollToDate(date, smooth = true) {
      const month = monthOf(date);
      this.selectedYear = Number(yearOf(date));
      this.renderedMonths[month] = true;
      this.openMonths[month] = true;

      this.$nextTick(() => {
        const el = document.querySelector(`[data-date="${date}"]`);
        if (el) el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "center" });
      });
    },

    scrollToToday() {
      this.scrollToDate(this.today);
    },

    // Form fields
    onArtistInput() {
      this.openLayer("artist");
      if (norm(this.form.artist)) this.resetAlbumFields();
      else this.clearAlbum();
    },

    onAlbumInput() {
      this.openLayer("album");
      if (!norm(this.form.album)) {
        this.clearAlbum();
        return;
      }
      this.useAlbum(this.findAlbum(this.form.album, this.form.artist, null));
    },

    selectArtist(artist) {
      this.form.artist = artist;
      this.closeLayer("artist");
    },

    selectFeat(feat) {
      this.form.featuring = feat;
      this.closeLayer("feat");
    },

    selectCanon(name) {
      this.canonFormInput = name;
      this.addCanonArtist();
      this.closeLayer("canon");
    },

    selectAlbum(row) {
      const album = this.albumById.get(row.id);
      if (!album) return;
      this.form.album = album.name;
      this.useAlbum(album);
      this.closeLayer("album");
    },

    useAlbum(album) {
      this.form.albumId = album ? album.id : null;
      if (!album) return;
      this.form.year ||= album.year;
      this.form.albumArt ||= album.cover;
    },

    addCanonArtist() {
      const name = this.canonFormInput.trim();
      if (!name || this.form.canonArtists.includes(name)) return;
      this.form.canonArtists.push(name);
      this.canonFormInput = "";
    },

    removeCanonArtist(index) {
      this.form.canonArtists.splice(index, 1);
    },

    // Clearing artist or album clears canon artists too
    clearArtist() {
      this.form.artist = "";
      this.clearAlbum();
    },

    clearAlbum() {
      this.resetAlbumFields();
      this.form.canonArtists = [];
      this.canonFormInput = "";
    },

    resetAlbumFields() {
      this.form.album = "";
      this.form.albumId = null;
      this.form.year = "";
      this.form.albumArt = "";
    },

    clearForm() {
      this.form = this.createEmptyForm(this.form.date);
      this.canonFormInput = "";
    },

    // Saving
    songExists(song, artist, date, ignoreDates = [date]) {
      const s = norm(song);
      const a = norm(artist);
      return this.entries.some(e =>
        !ignoreDates.includes(e.date) &&
        yearOf(e.date) === yearOf(date) &&
        norm(e.song) === s &&
        norm(e.artist) === a
      );
    },

    saveSong() {
      if (this.songExists(this.form.song, this.form.artist, this.form.date)) {
        this.setNotice(`You already logged this song in ${yearOf(this.form.date)}.`, "error");
        return;
      }

      const entry = {
        date: this.form.date,
        song: clean(this.form.song),
        artist: clean(this.form.artist),
        featuring: clean(this.form.featuring),
        album: clean(this.form.album),
        albumId: this.form.albumId,
        year: clean(this.form.year),
        albumArt: clean(this.form.albumArt),
        canonArtists: [...this.form.canonArtists],
      };
      this.linkAlbum(entry);

      const index = this.entries.findIndex(e => e.date === entry.date);
      if (index === -1) this.entries.push(entry);
      else this.entries.splice(index, 1, entry);

      this.pruneAlbums();
      this.persist();

      this.loadFormForDate(entry.date);
      this.setNotice("Saved");
    },

    // Move song
    onMoveInput(event) {
      const target = event.target.value;
      event.target.value = "";
      if (target) this.moveSong(target);
    },

    moveSong(target, mode) {
      const source = this.savedEntry;
      if (!source || target === source.date || this.hasUnsavedChanges) return;
      const from = source.date;
      const other = this.entries.find(e => e.date === target) || null;
      const ignore = [from, target];

      if (this.songExists(source.song, source.artist, target, ignore)) {
        this.setNotice(`Can't move: this song is already logged in ${yearOf(target)}.`, "error");
        return;
      }
      if (other && !mode) {
        this.moveDialog = { target, other };
        this.openModalLayer("move");
        return;
      }
      if (other && mode === "swap" && this.songExists(other.song, other.artist, from, ignore)) {
        this.setNotice(`Can't swap: "${other.song}" is already logged in ${yearOf(from)}.`, "error");
        return;
      }

      if (other && mode === "replace") this.entries.splice(this.entries.indexOf(other), 1);
      else if (other) other.date = from;
      source.date = target;
      this.pruneAlbums();
      this.persist();

      this.loadFormForDate(target);
      this.scrollToDate(target);
      const day = this.formatShort(target, yearOf(target) !== yearOf(from));
      if (!other) this.setNotice(`Moved to ${day}`);
      else if (mode === "replace") this.setNotice(`Moved to ${day}, replacing "${other.song}"`);
      else this.setNotice(`Swapped with "${other.song}" on ${day}`);
    },

    resolveMove(mode) {
      if (!this.moveDialog) return;
      const { target } = this.moveDialog;
      this.closeMoveDialog();
      this.moveSong(target, mode);
    },

    closeMoveDialog() {
      this.closeLayer("move", () => { this.moveDialog = null; });
    },

    // Stats
    stepStatsYear(delta) {
      this.statsYear += delta;
      this.statsMode = "year";
    },

    toggleStatYear(year) {
      this.selectedArtist = null;
      this.selectedStatYear = this.selectedStatYear === year ? null : year;
    },

    toggleStatArtist(name) {
      this.selectedStatYear = null;
      this.selectedArtist = this.selectedArtist === name ? null : name;
    },

    scrollYearsToNewest() {
      const el = this.$refs.yearScroll;
      if (el) el.scrollLeft = el.scrollWidth;
    },

    onRollingMove(event) {
      if (!this.rollingStats) return;
      const { points } = this.rollingStats;
      const rect = event.currentTarget.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width * 100;
      let nearest = 0;
      points.forEach((p, i) => {
        if (Math.abs(p.x - x) < Math.abs(points[nearest].x - x)) nearest = i;
      });
      this.rollingHover = nearest;
    },

    // Album modal
    openAlbumModal(id) {
      this.albumModal = id;
      this.albumCoverCustomInput = "";
      this.albumCoverPickerOpen = false;
      this.cancelAlbumFieldEdit();
      this.openModalLayer("albumModal");
    },

    closeAlbumModal() {
      this.closeLayer("albumModal", () => { this.albumModal = null; });
    },

    startAlbumFieldEdit(field) {
      this.albumEditingField = field;
      this.albumEditValue = clean(this.albumDetailData[field]);
    },

    cancelAlbumFieldEdit() {
      this.albumEditingField = null;
      this.albumEditValue = "";
    },

    confirmAlbumFieldEdit() {
      const field = this.albumEditingField;
      const value = clean(this.albumEditValue);
      this.cancelAlbumFieldEdit();

      const album = this.albumById.get(this.albumModal);
      if (!field || !album || value === clean(album[field])) return;
      if (!value && field !== "year") return;

      const formWasClean = !this.hasUnsavedChanges;
      const edited = { ...album, [field]: value };
      const twin = field !== "year" && this.albums.find(a =>
        a.id !== album.id && norm(a.name) === norm(edited.name) && norm(a.artist) === norm(edited.artist)
      );

      const target = twin || Object.assign(album, edited);
      this.entries.forEach(e => {
        if (e.albumId !== album.id) return;
        e.albumId = target.id;
        e.album = target.name;
      });
      if (twin) {
        this.albums = this.albums.filter(a => a.id !== album.id);
        this.albumModal = twin.id;
      }
      this.persist();

      if (formWasClean) this.loadFormForDate(this.form.date);
    },

    setAlbumCover(url) {
      const album = this.albumById.get(this.albumModal);
      if (!album) return;
      album.cover = url;
      this.persist();
      this.albumCoverPickerOpen = false;
      this.albumCoverCustomInput = "";
    },

    setCustomCover() {
      const url = this.albumCoverCustomInput.trim();
      if (url) this.setAlbumCover(url);
    },

    // Import / Export
    exportData() {
      this.closeLayer("data");
      const data = { version: 2, entries: this.entries, albums: this.albums };
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "song-per-day-data.json";
      link.click();
      URL.revokeObjectURL(url);
    },

    importData(event) {
      const input = event.target;
      const file = input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const data = JSON.parse(reader.result);
          if (!isRecord(data) || !Array.isArray(data.entries)) {
            throw new Error("the file has no list of entries.");
          }
          this.adoptData(data.entries, data.albums, data.albumCoverOverrides);
          this.loadFormForDate(this.form.date);
          this.setNotice(`Imported ${this.plural(this.entries.length, "song")}`);
        } catch (err) {
          this.setNotice("Import failed: " + err.message, "error");
        }
        input.value = "";
      };
      reader.onerror = () => {
        this.setNotice("Import failed: the file couldn't be read.", "error");
        input.value = "";
      };
      reader.readAsText(file);
    },
  },
});

app.component("suggestion-list", {
  props: { items: { type: Array, required: true }, state: { type: String, default: "" } },
  emits: ["pick"],
  template: `
    <div class="suggestions t-dropdown" data-origin="top-left" :class="items.length ? state : ''">
      <template v-if="state">
        <div v-for="item in items" :key="item.id || item" @mousedown.prevent="$emit('pick', item)">
          <slot :item="item">{{ item }}</slot>
        </div>
      </template>
    </div>`,
});

app.component("tied-names", {
  props: { top: { type: Object, required: true } },
  template: `
    <template v-for="(name, i) in top.names" :key="name"><span v-if="i" class="muted"> • </span>{{ name }}</template><span v-if="top.more" class="muted"> • +{{ top.more }} more</span>`,
});

app.component("chevron-icon", {
  template: `<svg class="chevron-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.5L8 10.5L12 6.5"/></svg>`,
});

app.directive("focus", { mounted(el) { el.focus(); el.select(); } });

app.mount("#app");
