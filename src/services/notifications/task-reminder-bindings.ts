export type ReminderMove = {
  taskId: string;
  listId: string;
  bodyHash: string;
  startedAt: number;
  sourceMissing: boolean;
  destinationMatches: boolean;
};

export type ReminderBinding = {
  notificationId: string;
  taskId: string;
  listId?: string;
  boundAt?: number;
  move?: ReminderMove;
};

export interface ReminderBindings {
  list(): Promise<ReminderBinding[]>;
  put(binding: ReminderBinding): Promise<void>;
  remove(id: string): Promise<void>;
}

async function open() {
  const { openTaskDatabase } = await import('@/services/storage/database');
  return openTaskDatabase();
}

let connection: ReturnType<typeof open> | undefined;
function database() {
  connection ??= open().catch((error: unknown) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

export const reminderBindings: ReminderBindings = {
  async list() {
    const rows = await (
      await database()
    ).getAllAsync<{ payload: string }>('SELECT payload FROM task_reminder_bindings');
    return rows.map(({ payload }) => JSON.parse(payload) as ReminderBinding);
  },
  async put(binding) {
    await (
      await database()
    ).runAsync(
      'INSERT OR REPLACE INTO task_reminder_bindings (notification_id, payload) VALUES (?, ?)',
      binding.notificationId,
      JSON.stringify(binding),
    );
  },
  async remove(id) {
    await (
      await database()
    ).runAsync('DELETE FROM task_reminder_bindings WHERE notification_id = ?', id);
  },
};
