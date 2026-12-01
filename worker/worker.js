const queue = require("./queue");
const { processTicket } = require("./processTicket");

/**
 * The polling loop. It keeps up to `concurrency` tickets in progress: it claims
 * as many as it has free slots, and claims again as soon as one finishes, or
 * every pollIntervalMs when there is nothing to do.
 *
 * run() resolves after stop() is called and the tickets in progress finish.
 * `embedder` is optional: without it, duplicate detection is off.
 */
const createWorker = ({ provider, embedder = null, config, logger }) => {
  const inFlight = new Set();
  let running = false;
  let wakeUp = null;

  // Sleep for `ms`, unless wake() is called first
  const nap = (ms) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        wakeUp = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      wakeUp = done;
    });

  const wake = () => wakeUp?.();

  const fillFreeSlots = async () => {
    const free = config.concurrency - inFlight.size;
    if (free <= 0) return;

    const tickets = await queue.claimTickets(free, config.leaseSeconds);

    for (const ticket of tickets) {
      const task = processTicket(ticket, { provider, embedder, config, logger })
        .catch((err) => {
          logger.error("Could not finish a ticket; it will be retried when its lease expires", {
            ticketId: ticket.id,
            error: err.message || err.code,
          });
        })
        .finally(() => {
          inFlight.delete(task);
          wake(); // a slot is free: look for more work now
        });
      inFlight.add(task);
    }
  };

  const run = async () => {
    running = true;
    logger.info("Worker started", {
      provider: provider.name,
      model: provider.model,
      duplicateDetection: embedder ? embedder.model : "off",
      ...config,
    });

    while (running) {
      try {
        await fillFreeSlots();
      } catch (err) {
        // e.g. the database is briefly unreachable: keep the worker alive and try again
        logger.error("Could not claim tickets", { error: err.message || err.code });
      }
      if (running) await nap(config.pollIntervalMs);
    }

    await Promise.allSettled([...inFlight]);
    logger.info("Worker stopped");
  };

  const stop = () => {
    running = false;
    wake();
  };

  return {
    run,
    stop,
    get inFlightCount() {
      return inFlight.size;
    },
  };
};

module.exports = { createWorker };
