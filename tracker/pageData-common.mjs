/**
 * What the page's data files share (SP-364): the projects a reader may
 * see and a ticket's comments in the trail's shape.
 */

/**
 * The projects a reader may see: every one when `only` is null (a loop, an
 * admin), else only those whose slug `only` (a Set) holds. Every page that
 * reads across projects narrows through this, so a person who is not an
 * admin never sees a project they are not on (store.projectsVisibleTo).
 */
export function visibleProjects(store, only) {
  const all = store.listProjects();
  return only == null ? all : all.filter((p) => only.has(p.slug));
}

/**
 * A ticket's comments in the shape the loop trail's readers take
 * (findPullRequest, findHumanHours), each with its author's kind as
 * `user.kind`, because those readers believe only a loop-written line: a
 * person's "PR opened:" is never the ticket's pull request. One actor read
 * per author, not per comment.
 */
export function trailComments(store, ticketId) {
  const kinds = new Map();
  const kindOf = (id) => {
    if (!kinds.has(id)) kinds.set(id, store.getActor(id)?.kind ?? null);
    return kinds.get(id);
  };
  return store.listComments(ticketId).map((c) => ({
    id: c.id, comment_text: c.body, date: String(Date.parse(c.createdAt)),
    user: { id: c.author, kind: kindOf(c.author) },
  }));
}

/**
 * `store` with each ticket's comments and events, and each actor, read from
 * the database at most once. A report over every ticket asks for the same
 * history several times; the server answers one request at a time, so those
 * repeats kept every other page waiting. Make one per answer and drop it
 * with the answer: it never sees a later write. Its lists are shared, so a
 * caller must not change them.
 */
export function readingOnce(store) {
  const once = (name) => {
    const kept = new Map();
    return (id) => {
      if (!kept.has(id)) kept.set(id, store[name](id));
      return kept.get(id);
    };
  };
  return Object.assign(Object.create(store), {
    listComments: once('listComments'),
    listEvents: once('listEvents'),
    getActor: once('getActor'),
    delegateOf: once('delegateOf'),
  });
}
