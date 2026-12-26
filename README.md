# Christmas Prediction Market

A prediction market for your living room. Everybody in the room predicts what will happen today: the board is on the TV, people play on their phones, and one person is the host.

![The board on the TV](docs/tv.png)

It uses play points. There are no wallets, no accounts and no real money in the app. It runs on one laptop, and phones on the same Wi-Fi join with a QR code.

## Start it

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/vancouvaz/christmas-prediction-market.git
cd christmas-prediction-market
npm install
npm start
```

The terminal prints the TV address, the host's address and the host's PIN.

| Screen | Address |
|---|---|
| TV board | `http://localhost:3000/tv`, full screen on the TV |
| Phones | scan the QR code on the TV |
| Host's desk | the phone address with `/admin` on the end, then the PIN |

Keep the laptop awake while you play. On a Mac, `caffeinate -dims npm start` does that.

## How to play

![Phones: all questions, one question, my picks](docs/phones.png)

- Everybody starts with the same number of points.
- Anybody can ask a question on their phone. The host approves it first.
- A question is yes or no, or it has a list of names ("Who will eat the most dessert?").
- Each question starts even. Predictions move the chance. A right prediction pays 1 point per share.
- Cash out all of a prediction, or a part of it, at any time.
- The host settles each question, and can correct a wrong answer later.
- If the host gives a prize, the Payouts tab shows each person's part of it. The host pays it. The app moves no money.

The host's desk shows the questions that wait, the results, and the best trades so far:

![The host's desk](docs/host.png)

## The secret player

The repo has a bot. It joins as a normal player with a normal name, and no screen says that it is a bot. Only the person who runs the game can start it, on the same computer:

```bash
npm run bot                    # plays as "Robin"
BOT_NAME="Zoe" npm run bot     # plays as "Zoe"
```

When somebody moves a question far from its usual chance, the bot takes the other side with a few points. It cashes out when other people bring the chance back, or when it goes wrong. It sees only what every player sees.

It keeps a small game moving, so there is always somebody on the other side. If you give a real prize, tell people about the bot, or leave it out of the prize.

To tell it what you are sure of, put `{"question id": "yes"}` in `data/tips.json`. It is then never on the other side of that question.

`Ctrl-C` stops it. It also stops when the host removes the player.

## Settings

| Variable | What it does |
|---|---|
| `PORT` | another port than 3000 (use the same one for the bot) |
| `ADMIN_PIN` | your own PIN for the host's desk |
| `PUBLIC_URL` | another address for the QR code |
| `DATA_DIR` | another folder for the saved game |
| `BOT_NAME` | the name of the bot |

The game is saved in `data/` after every prediction, so a restart loses nothing. That folder has the PIN and the players' codes. Git ignores it. Do not share it.

## If a phone cannot open the page

- It must be on the same Wi-Fi as the laptop, not on a guest network.
- If the computer asks whether `node` may accept incoming connections, allow it.
- Somebody who changes phones taps "I already joined" and types their name and 4-digit code.

This is made for a home network. Do not put it on the open internet.

## Tests

```bash
npm test
```
