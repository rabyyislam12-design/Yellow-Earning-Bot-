require("dotenv").config();

const fs = require("fs");
const admin = require("firebase-admin");
const { Telegraf, Markup } = require("telegraf");

const {
  BOT_TOKEN,
  ADMIN_ID,
  FIREBASE_SERVICE_ACCOUNT_PATH
} = process.env;

if (!BOT_TOKEN || !ADMIN_ID || !FIREBASE_SERVICE_ACCOUNT_PATH) {
  console.error("Missing configuration in .env file");
  process.exit(1);
}

if (!fs.existsSync(FIREBASE_SERVICE_ACCOUNT_PATH)) {
  console.error("Firebase service account file not found!");
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert(
    require(FIREBASE_SERVICE_ACCOUNT_PATH)
  )
});

const db = admin.firestore();
const bot = new Telegraf(BOT_TOKEN);
const adminId = String(ADMIN_ID);

const users = db.collection("users");
const tasks = db.collection("tasks");
const submissions = db.collection("submissions");

const pendingTask = new Map();

const starterTasks = [
  {
    id: "T1",
    title: "Join a Telegram Channel",
    reward: 2,
    instructions: "Join the channel and send screenshot proof."
  },
  {
    id: "T2",
    title: "Website Registration",
    reward: 5,
    instructions: "Register on the website and send screenshot proof."
  }
];

function isAdmin(ctx) {
  return String(ctx.from.id) === adminId;
}

// Create starter tasks
async function seedTasks() {
  for (const task of starterTasks) {
    const ref = tasks.doc(task.id);
    const snap = await ref.get();

    if (!snap.exists) {
      await ref.set({
        ...task,
        active: true
      });
    }
  }
}

// START COMMAND
bot.start(async (ctx) => {
  await users.doc(String(ctx.from.id)).set({
    id: String(ctx.from.id),
    name: ctx.from.first_name || "",
    username: ctx.from.username || "",
    joinedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });

  ctx.reply(
    "💛 Welcome to YELLOW EARNING BOT!\n\nChoose an option:",
    Markup.keyboard([
      ["📋 Available Tasks"],
      ["💰 My Balance", "📨 Submit Proof"],
      ["ℹ️ Help"]
    ]).resize()
  );
});

// AVAILABLE TASKS
bot.hears("📋 Available Tasks", async (ctx) => {
  const snap = await tasks.where("active", "==", true).get();

  if (snap.empty) {
    return ctx.reply("এখন কোনো কাজ চালু নেই।");
  }

  let message = "📋 AVAILABLE TASKS\n\n";

  snap.forEach((doc) => {
    const task = doc.data();

    message +=
      `${task.id} - ${task.title}\n` +
      `Reward: ৳${task.reward}\n` +
      `${task.instructions}\n\n`;
  });

  message += "কাজ জমা দিতে /submit T1 লিখুন।";

  ctx.reply(message);
});

// USER BALANCE
bot.hears("💰 My Balance", async (ctx) => {
  const snap = await users.doc(String(ctx.from.id)).get();

  const balance = snap.exists
    ? (snap.data().balance || 0)
    : 0;

  ctx.reply(`💰 Your Balance: ৳${balance}`);
});

// SUBMIT BUTTON
bot.hears("📨 Submit Proof", (ctx) => {
  ctx.reply("প্রথমে /submit T1 লিখে Task ID নির্বাচন করুন।");
});

// SUBMIT COMMAND
bot.command("submit", async (ctx) => {
  const taskId = (
    ctx.message.text.split(/\s+/)[1] || ""
  ).toUpperCase();

  if (!taskId) {
    return ctx.reply("ব্যবহার করুন: /submit T1");
  }

  const task = await tasks.doc(taskId).get();

  if (!task.exists || !task.data().active) {
    return ctx.reply("এই Task ID পাওয়া যায়নি।");
  }

  pendingTask.set(String(ctx.from.id), taskId);

  ctx.reply(
    `✅ Task ${taskId} Selected!\n\nএখন কাজের Screenshot পাঠান।`
  );
});

// RECEIVE SCREENSHOT
bot.on("photo", async (ctx) => {
  const userId = String(ctx.from.id);
  const taskId = pendingTask.get(userId);

  if (!taskId) {
    return ctx.reply("আগে /submit T1 লিখুন।");
  }

  const photo =
    ctx.message.photo[ctx.message.photo.length - 1];

  const ref = await submissions.add({
    userId,
    taskId,
    fileId: photo.file_id,
    status: "pending",
    createdAt: admin.firestore.FieldValue.serverTimestamp()
  });

  pendingTask.delete(userId);

  await ctx.reply(
    `✅ Screenshot Submitted!\nSubmission ID: ${ref.id}\n\nAdmin যাচাই করবেন।`
  );

  await ctx.telegram.sendMessage(
    adminId,
    `📩 NEW SUBMISSION\n\nUser ID: ${userId}\nTask: ${taskId}\nSubmission: ${ref.id}\n\nApprove: /approve ${ref.id}\nReject: /reject ${ref.id}`
  );

  await ctx.telegram.sendPhoto(
    adminId,
    photo.file_id
  );
});

// ADMIN PENDING LIST
bot.command("pending", async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply("Only Admin can use this command.");
  }

  const snap = await submissions
    .where("status", "==", "pending")
    .limit(20)
    .get();

  if (snap.empty) {
    return ctx.reply("No pending submissions.");
  }

  let message = "📋 PENDING SUBMISSIONS\n\n";

  snap.forEach((doc) => {
    const data = doc.data();

    message +=
      `ID: ${doc.id}\n` +
      `User: ${data.userId}\n` +
      `Task: ${data.taskId}\n\n`;
  });

  ctx.reply(message);
});

// ADMIN APPROVE
bot.command("approve", async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply("Only Admin can use this command.");
  }

  const id = ctx.message.text.split(/\s+/)[1];

  if (!id) {
    return ctx.reply("Usage: /approve SUBMISSION_ID");
  }

  const ref = submissions.doc(id);

  try {
    const result = await db.runTransaction(async (tx) => {
      const subSnap = await tx.get(ref);

      if (!subSnap.exists) {
        throw new Error("Submission not found.");
      }

      const sub = subSnap.data();

      if (sub.status !== "pending") {
        throw new Error("Already processed.");
      }

      const taskSnap = await tx.get(
        tasks.doc(sub.taskId)
      );

      if (!taskSnap.exists) {
        throw new Error("Task not found.");
      }

      const reward = Number(taskSnap.data().reward || 0);

      const userRef = users.doc(sub.userId);

      tx.set(userRef, {
        balance: admin.firestore.FieldValue.increment(reward)
      }, { merge: true });

      tx.update(ref, {
        status: "approved",
        reward,
        reviewedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return {
        userId: sub.userId,
        reward
      };
    });

    await ctx.reply(
      `✅ Approved!\n৳${result.reward} added to user balance.`
    );

    await ctx.telegram.sendMessage(
      result.userId,
      `🎉 Your task has been approved!\n৳${result.reward} added to your balance.`
    );

  } catch (error) {
    ctx.reply(`Error: ${error.message}`);
  }
});

// ADMIN REJECT
bot.command("reject", async (ctx) => {
  if (!isAdmin(ctx)) {
    return ctx.reply("Only Admin can use this command.");
  }

  const id = ctx.message.text.split(/\s+/)[1];

  if (!id) {
    return ctx.reply("Usage: /reject SUBMISSION_ID");
  }

  const ref = submissions.doc(id);
  const snap = await ref.get();

  if (!snap.exists) {
    return ctx.reply("Submission not found.");
  }

  if (snap.data().status !== "pending") {
    return ctx.reply("Already processed.");
  }

  await ref.update({
    status: "rejected",
    reviewedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  await ctx.reply("❌ Submission Rejected.");

  await ctx.telegram.sendMessage(
    snap.data().userId,
    "দুঃখিত! আপনার Screenshot অনুমোদিত হয়নি।"
  );
});

// HELP
bot.hears("ℹ️ Help", (ctx) => {
  ctx.reply(
    "💛 YELLOW EARNING BOT HELP\n\n" +
    "📋 Available Tasks - কাজ দেখুন\n" +
    "💰 My Balance - ব্যালেন্স দেখুন\n" +
    "📨 Submit Proof - Screenshot জমা দিন\n\n" +
    "Admin যাচাই করে Reward যোগ করবেন।"
  );
});

// TASK COMMAND
bot.command("tasks", async (ctx) => {
  const snap = await tasks
    .where("active", "==", true)
    .get();

  let message = "📋 AVAILABLE TASKS\n\n";

  snap.forEach((doc) => {
    const task = doc.data();
    message += `${task.id} - ${task.title} - ৳${task.reward}\n`;
  });

  ctx.reply(message);
});

// ERROR HANDLER
bot.catch((error, ctx) => {
  console.error("Bot Error:", error);

  ctx.reply(
    "একটি সমস্যা হয়েছে। পরে আবার চেষ্টা করুন।"
  ).catch(() => {});
});

// START BOT
seedTasks()
  .then(() => bot.launch())
  .then(() => {
    console.log("💛 YELLOW EARNING BOT is running!");
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
          
