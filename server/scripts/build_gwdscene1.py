"""Builds gwdscene1.json: the God Wars story - how Nex came to her prison.

Every spoken or narrated line holds the screen for LINE ticks (5 ticks = 3 s) before the next,
and no line is longer than ~8 words (kofi: 2-3 seconds to read each).
"""
import json, sys

LINE = 5

class Act:
    def __init__(self, title, plane, watch, music):
        self.d = {"title": title, "plane": plane, "watch": watch, "music": music, "events": []}
        self.t = 0
    def at(self, t):
        self.t = t; return self
    def wait(self, n):
        self.t += n; return self
    def ev(self, do, **kw):
        e = {"tick": self.t, "do": do}; e.update(kw); self.d["events"].append(e); return self
    # a line: the event now, then LINE ticks before the next line
    def say(self, who, text, gap=LINE):
        assert len(text.split()) <= 8, text
        self.ev("say", who=who, text=text); self.t += gap; return self
    def narrate(self, text, gap=LINE):
        assert len(text.split()) <= 8, text
        self.ev("narrate", text=text); self.t += gap; return self
    def voice(self, name, text, gap=LINE):
        self.ev("voice", name=name, text=text); self.t += gap; return self
    def done(self, pad=3):
        self.d["length"] = self.t + pad
        return self.d

acts = []

# Nex's chamber in the Ancient Prison: the ice caves. Box x 2910-2940, y 5188-5218, plane 0.
NEX_MAGES = {"fumus": 11283, "umbra": 11284, "cruor": 11285, "glacies": 11286}

# =====================================================================================
# ACT I - The Angel of Death (end of the Second Age, start of the Third)
# Lore: Zaros betrayed and banished; Nex leads the Zarosians holding the Mahjarrat ritual site;
# Saradomin's forces lure her and her army into a large icy cavern and, after great effort and
# sacrifice, enchant them into a frozen sleep; the Temple of Lost Ancients is built over it.
# =====================================================================================
a = Act("Act I: The Angel of Death", 0, [2934, 5189], 709)
a.at(0).ev("fade", out=True)
a.at(1)
a.narrate("The Second Age. The empire of Zaros.")
a.narrate("Betrayed by those he trusted most...")
a.narrate("...the Empty Lord was banished.")
a.narrate("His empire fell. War swept the world.")
s = a.t
a.ev("spawn", **{"as": "nex", "id": 11278, "at": [2913, 5202], "face": [2930, 5203]})
a.ev("spawn", **{"as": "fumus", "id": 11283, "at": [2911, 5207], "face": [2930, 5203], "group": "zar"})
a.ev("spawn", **{"as": "umbra", "id": 11284, "at": [2911, 5197], "face": [2930, 5203], "group": "zar"})
a.ev("spawn", **{"as": "cruor", "id": 11285, "at": [2914, 5209], "face": [2930, 5203], "group": "zar"})
a.ev("spawn", **{"as": "glacies", "id": 11286, "at": [2914, 5195], "face": [2930, 5203], "group": "zar"})
a.ev("army", group="zarmy", ids=[11290, 11291, 11292],
     tiles=[[2910, 5200], [2910, 5205], [2911, 5211], [2911, 5193], [2912, 5213], [2912, 5191]], face=[2930, 5203])
a.ev("army", group="knight", ids=[2213, 2214],
     tiles=[[2921, 5199], [2921, 5206], [2923, 5202], [2920, 5209], [2920, 5196]], face=[2913, 5203])
a.narrate("But one weapon still fought for him.", gap=2)
a.ev("focus", on="nex").wait(1)
a.ev("fade", out=False).wait(2)
a.ev("anim", who="nex", id=9189)
a.say("nex", "Zaros is gone. His empire is not.")
a.say("nex", "This ritual site is ours to hold.")
a.narrate("Nex led the last army of Zaros.")
a.ev("anim", who="nex", id=9188)
a.say("nex", "Fumus! Umbra! Cruor! Glacies!", gap=2)
a.ev("anim", who=["fumus", "umbra", "cruor", "glacies"], id=1979).wait(1)
a.ev("gfx", who=["fumus", "umbra", "cruor", "glacies"], id=409).wait(2)
a.say("fumus", "We stand with you, Legatus.")
a.narrate("Every battle only made her stronger.")
a.ev("focus", on="knight3")
a.say("knight3", "We cannot hold her! Fall back!")
a.say("knight1", "Into the ice caves! Run!", gap=1)
a.ev("walk", who="@knight", by=[11, 0]).wait(2)
a.ev("focus", on="nex")
a.say("nex", "Run, little knights. Run!", gap=2)
a.ev("walk", who="nex", to=[2918, 5202])
a.ev("walk", who=["@zar", "@zarmy"], by=[5, 0]).wait(2)
a.ev("shoot", **{"from": "nex", "to": "knight4", "style": "nexShadow", "kill": True}).wait(3)
a.ev("shoot", **{"from": "glacies", "to": "knight5", "style": "mageIce", "kill": True}).wait(2)
a.say("nex", "There is no escape.")
# the trap
a.narrate("But the caves were a trap.", gap=2)
a.ev("army", group="priest", ids=[2209],
     tiles=[[2938, 5197], [2938, 5208], [2929, 5216], [2929, 5189]], face=[2919, 5203])
a.ev("gfx", who="@priest", id=342, height=0)
a.ev("sound", id=200).wait(1)
a.ev("focus", on="priest2")
a.say("priest2", "Now! Bind her in the ice!", gap=2)
a.ev("focus", at=[2922, 5203], cycles=40)
a.ev("shoot", **{"from": "@priest", "to": "nex", "style": "priestIce", "block": False}).wait(3)
a.ev("shoot", **{"from": "priest1", "to": "glacies", "style": "priestIce"})
a.ev("shoot", **{"from": "priest3", "to": "fumus", "style": "priestIce"})
a.ev("shoot", **{"from": "priest4", "to": "umbra", "style": "priestIce"}).wait(1)
a.ev("focus", on="nex")
a.say("nex", "What is this? Ice?!")
a.ev("shoot", **{"from": "nex", "to": "priest3", "style": "nexBlood", "kill": True}).wait(2)
a.say("nex", "You dare chain the Angel of Death?")
a.ev("walk", who="@knight", to=[2922, 5203]).wait(2)
a.say("knight1", "For Saradomin! Hold her here!", gap=2)
a.ev("attack", **{"from": "nex", "to": "knight1", "anim": 9180, "kill": True}).wait(2)
a.ev("attack", **{"from": "nex", "to": "knight2", "anim": 9180, "kill": True}).wait(2)
a.ev("shoot", **{"from": "cruor", "to": "knight3", "style": "mageBlood", "kill": True}).wait(1)
a.narrate("Many gave their lives to hold her.")
a.ev("focus", at=[2922, 5203], cycles=30)
a.ev("shoot", **{"from": "@priest", "to": "nex", "style": "priestIce", "block": False}).wait(2)
a.ev("iceWave", centre=[2919, 5203], radius=12, step=3, perTick=2)
a.ev("flash", colour=8377599, strength=120, inCycles=15, outCycles=45)
a.ev("shake", power=2, ticks=2).wait(2)
a.ev("icePrison", who=["nex", "@zar"])
a.ev("sound", id=5244).wait(2)
a.ev("anim", who="nex", id=9183)
a.say("nex", "I... will... return...", gap=3)
a.ev("freeze", who=["nex", "@zar", "@zarmy"])
a.ev("flash", colour=15794175, strength=200, inCycles=10, outCycles=60).wait(3)
a.narrate("Nex and her army fell into frozen sleep.")
a.ev("focus", on="priest2")
a.say("priest2", "It is done. She sleeps.")
a.say("priest1", "Seal these caves for all time.")
a.say("priest4", "Raise a temple over her prison.")
a.ev("focus", at=[2922, 5203], cycles=60)
a.narrate("The Temple of Lost Ancients rose above.")
a.narrate("And the world above forgot her.", gap=2)
a.ev("fade", out=True).wait(3)
acts.append(a.done())

# =====================================================================================
# ACT II - The Godsword (about a thousand years later, near the end of the God Wars)
# Lore: Saradomin, Armadyl and Bandos forge the godsword to end Zamorak; Armadyl's aviansie
# carry it; Zamorak's demons ambush them; they retreat into the Temple of Lost Ancients;
# Bandos and Saradomin send reinforcements; old distrust returns and the alliance breaks;
# a four-way battle for the godsword, which is believed to have shattered.
# Main dungeon, plane 2, the battlefield round [2885, 5303].
# =====================================================================================
a = Act("Act II: The Godsword", 2, [2896, 5292], 404)
a.at(0).ev("fade", out=True).wait(1)
a.narrate("A thousand years passed.")
a.narrate("Zamorak's armies seemed unstoppable.")
a.narrate("So three gods forged a weapon together.")
a.narrate("The godsword. A blade to slay a god.", gap=1)
a.ev("spawn", **{"as": "kree", "id": 3162, "at": [2875, 5303], "face": [2893, 5306]})
a.ev("army", group="avi", ids=[3169, 3170, 3171, 3163, 3164, 3165],
     tiles=[[2873, 5299], [2875, 5296], [2876, 5299], [2877, 5310], [2873, 5310], [2880, 5307]], face=[2893, 5306])
a.ev("focus", on="kree").wait(1)
a.ev("fade", out=False).wait(2)
a.ev("anim", who="kree", id=6980)
a.say("kree", "Kraaaw! The blade must reach Saradomin!")
a.narrate("Armadyl's aviansie carried it south.")
# the ambush
a.ev("spawn", **{"as": "kril", "id": 3129, "at": [2891, 5304], "face": [2876, 5304], "gfx": 1224})
a.ev("army", group="demon", ids=[3134, 3133, 3135, 3138, 3130, 3131],
     tiles=[[2896, 5303], [2892, 5301], [2896, 5312], [2891, 5310], [2897, 5297], [2890, 5299]], face=[2876, 5304])
a.ev("shake", power=2, ticks=2)
a.ev("focus", on="kril").wait(1)
a.ev("anim", who="kril", id=6948)
a.say("kril", "YARRRRRRR!")
a.say("kril", "Take the blade for Zamorak!", gap=2)
a.ev("shoot", **{"from": "kril", "to": "kree", "style": "krilFlames"})
a.ev("attack", **{"from": "demon1", "to": "avi3"}).wait(2)
a.ev("shoot", **{"from": "demon6", "to": "avi6", "style": "zaklnFire", "kill": True})
a.ev("attack", **{"from": "demon5", "to": "avi2", "kill": True}).wait(2)
a.ev("focus", on="kree")
a.say("kree", "Into the temple! Hold the line!", gap=2)
a.ev("shoot", **{"from": "kree", "to": ["demon1", "demon2"], "style": "kreeTornado", "kill": True}).wait(2)
a.narrate("Trapped, the aviansie called for help.")
# Bandos's and Saradomin's reinforcements
a.ev("spawn", **{"as": "graardor", "id": 2215, "at": [2885, 5313], "face": [2893, 5306], "gfx": 1203})
a.ev("army", group="bandos", ids=[2237, 2245, 2233, 2216, 2217, 2218],
     tiles=[[2883, 5308], [2887, 5311], [2881, 5311], [2889, 5315], [2882, 5314], [2890, 5312]], face=[2893, 5306])
a.ev("focus", on="graardor").wait(1)
a.ev("anim", who="graardor", id=7018)
a.say("graardor", "GRAAAAAAAAAR!")
a.say("graardor", "Bandos wants a war. Bandos gets one!")
a.ev("spawn", **{"as": "zily", "id": 2205, "at": [2884, 5295], "face": [2893, 5306], "gfx": 1221})
a.ev("army", group="sara", ids=[2213, 2214, 2206, 2207, 2208, 2209],
     tiles=[[2888, 5295], [2882, 5294], [2883, 5297], [2887, 5291], [2891, 5293], [2880, 5297]], face=[2893, 5306])
a.ev("focus", on="zily").wait(1)
a.ev("anim", who="zily", id=6970)
a.say("zily", "Saradomin lend me strength!")
a.say("zily", "Protect the godsword! Drive them back!", gap=2)
# three gods fight as one
a.ev("focus", at=[2886, 5304], cycles=40)
a.ev("shoot", **{"from": "zily", "to": "kril", "style": "zilyMagic"})
a.ev("shoot", **{"from": "graardor", "to": ["demon3", "demon4"], "style": "graardorRanged", "kill": True}).wait(2)
a.ev("shoot", **{"from": "kree", "to": "kril", "style": "kreeBlast"})
a.ev("shoot", **{"from": "sara5", "to": "demon5", "style": "breeBolt", "kill": True})
a.ev("attack", **{"from": "bandos1", "to": "demon6", "kill": True}).wait(2)
a.ev("shoot", **{"from": "kril", "to": "graardor", "style": "krilFlames"}).wait(1)
a.ev("focus", on="kril")
a.say("kril", "Zamorak curse you all!", gap=2)
a.ev("focus", at=[2886, 5304], cycles=40)
a.narrate("For a time, three gods fought as one.")
a.narrate("But old distrust soon returned.")
a.ev("focus", on="graardor")
a.say("graardor", "Why should Bandos share the blade?")
a.ev("focus", on="kree")
a.say("kree", "Armadyl forged it. It is ours!")
a.ev("focus", on="zily")
a.say("zily", "Traitors! The godsword is Saradomin's!", gap=2)
# the alliance breaks: a free-for-all
a.ev("focus", at=[2886, 5304], cycles=40)
a.ev("attack", **{"from": "graardor", "to": "kree", "anim": 7018, "sound": 3871})
a.ev("shoot", **{"from": "zily", "to": "graardor", "style": "zilyMagic"})
a.ev("shake", power=2, ticks=2).wait(2)
a.ev("shoot", **{"from": "kree", "to": "zily", "style": "kreeTornado"})
a.ev("shoot", **{"from": "kril", "to": "zily", "style": "krilFlames"})
a.ev("attack", **{"from": "bandos2", "to": "avi1", "kill": True})
a.ev("attack", **{"from": "sara1", "to": "bandos3"}).wait(2)
a.narrate("The alliance shattered. All four fought.", gap=2)
a.ev("shoot", **{"from": "graardor", "to": ["sara2", "avi4"], "style": "graardorRanged", "kill": True})
a.ev("attack", **{"from": "sara3", "to": "bandos1", "kill": True}).wait(3)
a.ev("flash", colour=16777215, strength=150, inCycles=8, outCycles=40)
a.ev("shake", power=3, ticks=2)
a.narrate("It is said the godsword shattered.")
a.ev("shoot", **{"from": "kril", "to": "kree", "style": "krilFlames"})
a.ev("shoot", **{"from": "zily", "to": "kril", "style": "zilyMagic"}).wait(1)
a.narrate("The battle raged above her prison.", gap=2)
a.ev("fade", out=True).wait(3)
acts.append(a.done())

# =====================================================================================
# ACT III - The Ritual
# Lore: war-weary Saradominists (Ashuelot Reis among them) follow a priest who says only Guthix
# can end the war; he teaches them a ritual "to wake Guthix" and leads them into the ice caves;
# it wakes Nex and destroys the prison's enchantments; he was Sliske, and Nex called him by name;
# he left, never seen again; Nex slaughtered the priests; Ashuelot fell first but did not die.
# =====================================================================================
a = Act("Act III: The Ritual", 0, [2934, 5189], 709)
a.at(0).ev("fade", out=True)
a.ev("spawn", **{"as": "nex", "id": 11278, "at": [2924, 5202], "face": [2910, 5203]})
for name, (tile, face) in {"fumus": ([2913, 5215], [2925, 5203]), "umbra": ([2937, 5215], [2925, 5203]),
                           "cruor": ([2937, 5191], [2925, 5203]), "glacies": ([2913, 5191], [2925, 5203])}.items():
    a.ev("spawn", **{"as": name, "id": NEX_MAGES[name], "at": tile, "face": face, "group": "zar"})
a.ev("army", group="zarmy", ids=[11290, 11291, 11292, 11290],
     tiles=[[2916, 5197], [2933, 5197], [2916, 5209], [2933, 5209]], face=[2925, 5203])
a.wait(1)
a.ev("icePrison", who=["nex", "@zar"])
a.ev("freeze", who=["nex", "@zar", "@zarmy"])
a.narrate("Long years passed. The war dragged on.")
a.narrate("Many Saradominists grew weary of fighting.")
a.narrate("Ashuelot Reis was one of them.", gap=1)
a.ev("spawn", **{"as": "ashuelot", "id": 11288, "at": [2911, 5201], "face": [2925, 5203], "name": "Ashuelot Reis"})
a.ev("spawn", **{"as": "stranger", "id": 2209, "at": [2911, 5204], "face": [2925, 5203], "name": "The priest"})
a.ev("army", group="druid", ids=[2209], tiles=[[2910, 5199], [2910, 5206], [2910, 5202], [2911, 5208]], face=[2925, 5203])
a.ev("focus", on="ashuelot").wait(1)
a.ev("fade", out=False).wait(1)
a.ev("walk", who="ashuelot", to=[2917, 5200])
a.ev("walk", who="stranger", to=[2917, 5205])
a.ev("walk", who="@druid", by=[4, 0]).wait(3)
a.say("ashuelot", "Will this war ever end?")
a.ev("focus", on="stranger")
a.say("stranger", "Saradomin will never end it.")
a.say("stranger", "Only Guthix can end the God Wars.")
a.ev("focus", on="ashuelot")
a.say("ashuelot", "Guthix sleeps. How could we wake him?")
a.ev("focus", on="stranger")
a.say("stranger", "I know an ancient ritual.")
a.say("stranger", "Here, in the ice. We begin.")
a.narrate("They abandoned Saradomin and followed Guthix.", gap=0)
# into the circle round the sleeping prisoner
a.ev("walk", who="ashuelot", to=[2925, 5198])
a.ev("walk", who="stranger", to=[2920, 5203])
a.ev("walk", who="druid1", to=[2930, 5203])
a.ev("walk", who="druid2", to=[2925, 5208])
a.ev("walk", who="druid3", to=[2921, 5207])
a.ev("walk", who="druid4", to=[2929, 5199]).wait(5)
a.ev("focus", at=[2925, 5203], cycles=40)
a.ev("face", who=["ashuelot", "stranger", "@druid"], to="nex").wait(1)
for i in range(4):
    a.ev("shoot", **{"from": ["ashuelot", "@druid"], "to": "nex", "style": "ritual", "block": False})
    if i == 0:
        a.say("ashuelot", "Guthix, God of Balance, hear us!", gap=3)
    elif i == 1:
        a.say("druid1", "Awaken! End the God Wars!", gap=3)
    elif i == 2:
        a.ev("shake", power=1, ticks=2)
        a.narrate("The ritual was not what it seemed.", gap=3)
    else:
        a.wait(3)
a.ev("flash", colour=10829823, strength=150, inCycles=10, outCycles=40)
a.ev("shake", power=3, ticks=3)
a.ev("thaw", who=["nex", "@zar"], gfx=2005)
a.ev("sound", id=5287).wait(1)
a.narrate("It shattered the seals on her prison.", gap=1)
a.ev("music", id=711)
a.ev("focus", on="nex")
a.ev("anim", who="nex", id=9182)
a.ev("sound", id=5303)
a.say("nex", "AT LAST!", gap=3)
a.ev("anim", who=["@zar"], id=1979)
a.ev("gfx", who=["@zar", "@zarmy"], id=369).wait(2)
a.ev("focus", on="ashuelot")
a.say("ashuelot", "That... that is not Guthix...")
a.ev("focus", on="stranger")
a.ev("transform", who="stranger", id=12314, name="Sliske")
a.ev("gfx", who="stranger", id=409)
a.ev("sound", id=198).wait(1)
a.narrate("The priest had never followed Guthix.")
a.ev("focus", on="nex")
a.ev("face", who="nex", to="stranger")
a.say("nex", "Sliske. You set me free.")
a.ev("focus", on="stranger")
a.say("stranger", "Welcome back, Nex. Zaros needs you.")
a.say("stranger", "I'll leave you to your fun.", gap=2)
a.ev("gfx", who="stranger", id=342)
a.ev("anim", who="stranger", id=1816)
a.ev("sound", id=200).wait(2)
a.ev("remove", who="stranger").wait(1)
a.narrate("Sliske left. He was never seen again.")
a.ev("focus", on="nex")
a.ev("face", who="nex", to="ashuelot")
a.say("nex", "Mortals, only death awaits you here...", gap=2)
a.ev("shoot", **{"from": "nex", "to": "ashuelot", "style": "nexIce", "kill": True}).wait(2)
a.ev("shoot", **{"from": "nex", "to": "druid1", "style": "nexBlood", "kill": True})
a.ev("shoot", **{"from": "glacies", "to": "druid3", "style": "mageIce", "kill": True}).wait(2)
a.ev("shoot", **{"from": "nex", "to": "druid2", "style": "nexSmoke", "kill": True})
a.ev("shoot", **{"from": "umbra", "to": "druid4", "style": "mageShadow", "kill": True}).wait(2)
a.narrate("Ashuelot fell first, but did not die.")
a.narrate("The ritual bound her here, a spirit.")
a.ev("spawn", **{"as": "spirit", "id": 11289, "at": [2925, 5197], "face": [2925, 5203], "name": "Ashuelot Reis", "gfx": 2015})
a.wait(2)
a.ev("focus", on="nex")
a.ev("anim", who="nex", id=9189)
a.say("nex", "My revenge will be great...", gap=2)
a.ev("walk", who=["nex", "@zar", "@zarmy"], by=[-12, 0]).wait(2)
a.narrate("Nex and her army broke free.", gap=2)
a.ev("fade", out=True).wait(3)
acts.append(a.done())

# =====================================================================================
# ACT IV - The Four United
# Lore: still weak from her sleep, Nex quickly laid waste to vast numbers from all sides; she
# posed such a danger that the four armies temporarily joined forces to drive her back into the
# prison; they pushed her forces back past the Frozen Door and resealed it, but could not fix the
# enchantments the ritual destroyed. Main dungeon, plane 2, by the Frozen Door (south, ~2883,5280).
# =====================================================================================
a = Act("Act IV: The Four United", 2, [2900, 5284], 404)
a.at(0).ev("fade", out=True)
a.ev("spawn", **{"as": "zily", "id": 2205, "at": [2886, 5291], "face": [2876, 5290]})
a.ev("spawn", **{"as": "graardor", "id": 2215, "at": [2876, 5290], "face": [2886, 5291]})
a.ev("spawn", **{"as": "kree", "id": 3162, "at": [2869, 5283], "face": [2891, 5288]})
a.ev("spawn", **{"as": "kril", "id": 3129, "at": [2891, 5287], "face": [2876, 5290]})
a.ev("army", group="foes", ids=[2213, 3169, 3134, 2237, 2214, 3170, 3135, 2245],
     tiles=[[2886, 5288], [2874, 5292], [2896, 5292], [2881, 5292], [2880, 5290], [2873, 5289], [2897, 5287], [2878, 5288]],
     face=[2884, 5289])
a.wait(1)
a.narrate("Above, the four armies still fought on.", gap=1)
a.ev("focus", at=[2884, 5289]).wait(1)
a.ev("fade", out=False).wait(2)
a.ev("attack", **{"from": "graardor", "to": "zily", "anim": 7018, "sound": 3871})
a.ev("attack", **{"from": "foes1", "to": "foes4"})
a.say("graardor", "Crush them underfoot!", gap=2)
a.ev("shoot", **{"from": "kril", "to": "kree", "style": "krilFlames"})
a.ev("attack", **{"from": "foes3", "to": "foes5"})
a.say("kril", "Flay them all!", gap=2)
# she breaks out
a.ev("flash", colour=10829823, strength=160, inCycles=8, outCycles=40)
a.ev("shake", power=3, ticks=3)
a.ev("sound", id=5303)
a.ev("music", id=711)
a.ev("spawn", **{"as": "nex", "id": 11278, "at": [2882, 5281], "face": [2884, 5290], "anim": 9182})
for name, tile in {"fumus": [2879, 5281], "umbra": [2887, 5281], "cruor": [2878, 5284], "glacies": [2888, 5284]}.items():
    a.ev("spawn", **{"as": name, "id": NEX_MAGES[name], "at": tile, "face": [2884, 5290], "group": "zar", "gfx": 409})
a.ev("army", group="zarmy", ids=[11290, 11291, 11292, 11290, 11291],
     tiles=[[2881, 5279], [2885, 5279], [2876, 5282], [2890, 5282], [2883, 5278]], face=[2884, 5290])
a.ev("focus", on="nex").wait(1)
a.say("nex", "Fear the shadow!", gap=2)
a.ev("anim", who="nex", id=9186)
a.ev("gfx", at=[2886, 5288], id=383)
a.ev("gfx", at=[2880, 5290], id=383)
a.ev("gfx", at=[2878, 5288], id=383).wait(2)
a.ev("die", who=["foes1", "foes5", "foes8"]).wait(1)
a.narrate("Even weakened, she slaughtered every side.", gap=2)
a.ev("focus", at=[2884, 5287], cycles=30)
a.ev("shoot", **{"from": "glacies", "to": "foes2", "style": "mageIce", "kill": True})
a.ev("shoot", **{"from": "fumus", "to": "foes6", "style": "mageSmoke", "kill": True}).wait(2)
a.ev("shoot", **{"from": "cruor", "to": "foes4", "style": "mageBlood", "kill": True})
a.ev("shoot", **{"from": "umbra", "to": "foes3", "style": "mageShadow", "kill": True}).wait(2)
a.ev("shoot", **{"from": "nex", "to": "foes7", "style": "nexZaros", "kill": True}).wait(2)
a.ev("focus", on="zily")
a.say("zily", "That is Nex! Zaros's Angel of Death!")
a.ev("focus", on="kree")
a.say("kree", "Kraaaw! She will destroy us all!")
a.ev("focus", on="graardor")
a.say("graardor", "Bandos fears nothing!", gap=1)
a.ev("shoot", **{"from": "graardor", "to": "nex", "style": "graardorRanged", "block": False}).wait(2)
a.ev("shoot", **{"from": "nex", "to": "graardor", "style": "nexBlood"}).wait(2)
a.ev("focus", on="kril")
a.say("kril", "Even Zamorak's legions bleed before her.")
a.ev("focus", on="zily")
a.say("zily", "Then we stand together. Only this once.")
a.ev("focus", on="kril")
a.say("kril", "...Agreed. Only this once.")
a.ev("focus", on="graardor")
a.say("graardor", "Fine! We smash her first!")
a.ev("focus", on="kree")
a.say("kree", "For Armadyl! For all of us!", gap=2)
a.narrate("For once, the four armies stood together.", gap=1)
# the four as one
a.ev("focus", at=[2883, 5285], cycles=30)
a.ev("face", who=["zily", "graardor", "kree", "kril"], to="nex").wait(1)
for i, (mages, army) in enumerate([("fumus", ["zarmy1", "zarmy3"]), ("umbra", ["zarmy2", "zarmy4"]),
                                   ("cruor", ["zarmy5"]), ("glacies", [])]):
    a.ev("shoot", **{"from": "zily", "to": mages, "style": "zilyMagic", "kill": True})
    a.ev("shoot", **{"from": "kree", "to": "nex", "style": "kreeTornado", "block": False})
    a.ev("shoot", **{"from": "kril", "to": army or "nex", "style": "krilFlames", "kill": bool(army), "block": False})
    a.ev("shoot", **{"from": "graardor", "to": "nex", "style": "graardorRanged", "block": False})
    a.ev("anim", who="nex", id=9185)
    a.ev("shake", power=1, ticks=1)
    if i == 0:
        a.wait(2).ev("shoot", **{"from": "nex", "to": ["zily", "graardor", "kree", "kril"], "style": "nexIce"}).wait(1)
        a.say("nex", "You cannot imprison me forever!")
    elif i == 1:
        a.wait(2)
        a.ev("walk", who="nex", to=[2882, 5282])
        a.ev("walk", who=["zily", "graardor", "kril"], by=[0, -2])
        a.say("zily", "Drive her back! Back into the ice!")
    elif i == 2:
        a.wait(2).ev("shoot", **{"from": "nex", "to": ["zily", "graardor", "kree", "kril"], "style": "nexSmoke"}).wait(1)
        a.say("nex", "Face me and know despair...")
    else:
        a.wait(3)
a.ev("walk", who="nex", to=[2882, 5279]).wait(1)
a.ev("anim", who="nex", id=9187)
a.say("nex", "My revenge will be great...", gap=2)
a.ev("gfx", who="nex", id=2005)
a.ev("flash", colour=8377599, strength=170, inCycles=10, outCycles=50)
a.ev("shake", power=2, ticks=2)
a.ev("sound", id=5244)
a.ev("remove", who="nex")
a.ev("music", id=404).wait(2)
a.ev("focus", at=[2883, 5281], cycles=40)
a.narrate("They drove her back past the Frozen Door.")
a.ev("iceWave", centre=[2883, 5280], radius=4, step=2, perTick=2)
a.ev("sound", id=168)
a.narrate("Together, they sealed the prison again.")
a.narrate("But the lost enchantments could not be restored.")
a.ev("focus", on="zily")
a.say("zily", "Let this door never open again.")
a.ev("focus", on="kril")
a.say("kril", "Our truce ends here, Zilyana.", gap=2)
a.ev("focus", at=[2884, 5289], cycles=40)
a.ev("shoot", **{"from": "kril", "to": "zily", "style": "krilFlames"})
a.ev("attack", **{"from": "graardor", "to": "kree", "anim": 7018, "sound": 3871}).wait(2)
a.narrate("The alliance ended as fast as it began.", gap=2)
a.ev("fade", out=True).wait(3)
acts.append(a.done())

# =====================================================================================
# ACT V - Frozen in Time
# Lore (OSRS Godsword): the temple and the armies within were frozen by a follower of Guthix,
# undisturbed for thousands of years, their battle and the godsword long forgotten. The voice
# behind the Frozen Door: its Locked Laments.
# =====================================================================================
a = Act("Act V: Frozen in Time", 2, [2896, 5292], 404)
a.at(0).ev("fade", out=True)
a.ev("spawn", **{"as": "kree", "id": 3162, "at": [2875, 5303], "face": [2891, 5304]})
a.ev("spawn", **{"as": "kril", "id": 3129, "at": [2891, 5304], "face": [2876, 5304]})
a.ev("spawn", **{"as": "graardor", "id": 2215, "at": [2885, 5313], "face": [2884, 5295]})
a.ev("spawn", **{"as": "zily", "id": 2205, "at": [2884, 5296], "face": [2885, 5313]})
a.ev("army", group="all", ids=[3169, 3134, 2237, 2213, 3170, 3135, 2245, 2214, 2206, 3130, 2216, 3163],
     tiles=[[2873, 5299], [2896, 5303], [2883, 5308], [2888, 5295], [2876, 5299], [2892, 5301], [2887, 5311],
            [2882, 5294], [2883, 5298], [2897, 5297], [2881, 5311], [2877, 5310]], face=[2886, 5304])
a.wait(1)
a.narrate("Still the war for the godsword raged.", gap=1)
a.ev("focus", at=[2886, 5304]).wait(1)
a.ev("fade", out=False).wait(2)
a.ev("shoot", **{"from": "kril", "to": "zily", "style": "krilFlames"})
a.ev("shoot", **{"from": "kree", "to": "graardor", "style": "kreeTornado"})
a.ev("attack", **{"from": "all3", "to": "all4"})
a.ev("attack", **{"from": "all2", "to": "all1"})
a.narrate("Its fury threatened the balance of the world.", gap=2)
a.ev("shoot", **{"from": "graardor", "to": "kril", "style": "graardorRanged"})
a.ev("shoot", **{"from": "zily", "to": "kree", "style": "zilyMagic"})
a.ev("attack", **{"from": "all6", "to": "all5"})
a.ev("attack", **{"from": "all9", "to": "all7"}).wait(2)
a.ev("spawn", **{"as": "guthix", "id": 3258, "at": [2886, 5300], "face": [2886, 5306], "gfx": 342, "name": "Follower of Guthix"})
a.ev("sound", id=200)
a.ev("focus", on="guthix").wait(1)
a.narrate("Then a follower of Guthix stepped in.")
a.ev("anim", who="guthix", id=811)
a.say("guthix", "Enough. Sleep now, all of you.", gap=2)
a.ev("focus", at=[2886, 5304], cycles=30)
a.ev("anim", who="guthix", id=1167)
a.ev("iceWave", centre=[2886, 5303], radius=15, step=3, perTick=2)
a.ev("flash", colour=15794175, strength=210, inCycles=15, outCycles=70)
a.ev("shake", power=3, ticks=3)
a.ev("sound", id=171)
a.ev("freeze", who=["kree", "kril", "graardor", "zily", "@all"]).wait(3)
a.ev("remove", who="guthix")
a.narrate("The temple froze, every army inside it.")
a.narrate("Frozen in time, for thousands of years.")
a.narrate("Their war, and the godsword, forgotten.", gap=2)
a.ev("fade", out=True).wait(3)
# the voice behind the door
a.ev("remove", who="*")
a.ev("music", id=709)
a.ev("focus", at=[2883, 5281]).wait(1)
a.ev("fade", out=False).wait(2)
a.narrate("But beneath the ice, one prisoner waits...")
a.voice("Strange voice", "Give me the power of shadow...")
a.voice("Strange voice", "You cannot imprison me forever...")
a.ev("shake", power=1, ticks=2)
a.voice("Strange voice", "Face me and know despair...", gap=6)
a.ev("fade", out=True).wait(3)
acts.append(a.done())

scene = {
    "_readme": (
        "God Wars story 1: how Nex came to her prison (kofi 2026-11-13). Built by "
        "scripts/build_gwdscene1.py - edit there and rebuild, or here and keep it. Tiles are the real "
        "map's [x, y] on the act's plane (the scene plays in a private copy, `copy`). Ticks are counted "
        "from each act's start; every line holds ~5 ticks (3 s). ::gwdscene1 <act> starts at an act."
    ),
    "_lore": [
        "OSRS Wiki, Nex: after the Betrayal of Zaros, Nex led the Zarosians securing the Mahjarrat ritual site; around the start of the Third Age Saradomin's forces lured her and her army into a large icy cavern and enchanted them into a frozen sleep, then built the Temple of Lost Ancients over it.",
        "OSRS Wiki, Godsword: Saradomin, Armadyl and Bandos forged it against Zamorak; Zamorak ambushed the aviansie carrying it; they retreated into the temple; Bandos and Saradomin reinforced them; the alliance dissolved into a four-way battle; the godsword is believed to have shattered; the temple and armies were frozen by a follower of Guthix.",
        "Ashuelot Reis (OSRS): war-weary Saradominists followed a priest secretly converted to Guthix; his ritual to wake Guthix woke Nex and destroyed the prison's enchantments; Nex called him Sliske; the four armies temporarily joined forces to drive her back and resealed it but could not fix the enchantments; Ashuelot fell first and was bound to the prison.",
        "Frozen Door laments (OSRS): Give me the power of shadow... / You cannot imprison me forever... / Face me and know despair... / Mortals, only death awaits you here..."
    ],
    "title": "The God Wars: the Angel of Death's prison",
    "endMessage": "The story ends. Nex waits behind the Frozen Door.",
    "copy": {"_readme": "Chunks copied, every plane: x 2848-2943, y 5184-5335 (the Ancient Prison and the main dungeon).",
             "chunkX": 356, "chunkY": 648, "width": 12, "height": 19},
    "names": {
        "nex": "Nex", "fumus": "Fumus", "umbra": "Umbra", "cruor": "Cruor", "glacies": "Glacies",
        "kree": "Kree'arra", "kril": "K'ril Tsutsaroth", "graardor": "General Graardor", "zily": "Commander Zilyana",
        "knight1": "Knight of Saradomin", "knight2": "Knight of Saradomin", "knight3": "Knight of Saradomin",
        "knight4": "Knight of Saradomin", "knight5": "Knight of Saradomin",
        "priest1": "Saradomin priest", "priest2": "Saradomin priest", "priest3": "Saradomin priest", "priest4": "Saradomin priest",
        "druid1": "Priest", "druid2": "Priest", "druid3": "Priest", "druid4": "Priest",
        "stranger": "Sliske"
    },
    "colours": {
        "default": "ffffff", "narrator": "7fd4ff", "title": "ffb83f",
        "Nex": "a53fff", "Fumus": "a53fff", "Umbra": "a53fff", "Cruor": "a53fff", "Glacies": "a53fff",
        "Strange voice": "a53fff", "Sliske": "c080ff", "The priest": "4f9fff",
        "Commander Zilyana": "4f9fff", "Knight of Saradomin": "4f9fff", "Saradomin priest": "4f9fff", "Priest": "6fbf4f",
        "Ashuelot Reis": "6fbf4f", "Follower of Guthix": "6fbf4f",
        "General Graardor": "d08a3a", "K'ril Tsutsaroth": "ef1020", "Kree'arra": "3fd0c0"
    },
    "anims": {
        "_readme": "Attack / block / death where npc-combat-defs.json has none (npc-animations.json + sequence names).",
        "2213": {"attack": 406, "block": 410, "death": 836}, "2214": {"attack": 401, "block": 403, "death": 836},
        "2209": {"attack": 811, "block": 415, "death": 836},
        "3169": {"attack": 6956, "block": 6958, "death": 6959}, "3170": {"attack": 6956, "block": 6958, "death": 6959},
        "3171": {"attack": 6956, "block": 6958, "death": 6959},
        "3133": {"attack": 6581, "block": 6574, "death": 6576}, "3135": {"attack": 6536, "block": 6538, "death": 6537},
        "3138": {"attack": 1552, "block": 1550, "death": 1553},
        "2237": {"attack": 4320, "block": 4322, "death": 7031}, "2233": {"attack": 359, "block": 360, "death": 361},
        "11288": {"death": 836}, "3258": {"attack": 811, "block": 424, "death": 836}
    },
    "styles": {
        "_readme": "Casts. anim = caster's; projectile ids/heights as each boss's own (nex.json, godwars/*.js); impact = graphic on landing.",
        "nexSmoke": {"anim": 9189, "sound": 5256, "projectile": {"id": 1997, "start": 46, "angle": 5, "progress": 84, "startHeight": 25, "endHeight": 24}, "impact": 1998, "impactHeight": 100, "impactSound": 5277},
        "nexShadow": {"anim": 9189, "sound": 5200, "projectile": {"id": 1999, "start": 46, "angle": 5, "progress": 84, "startHeight": 35, "endHeight": 32}, "impact": 383, "impactSound": 5288},
        "nexBlood": {"anim": 9188, "sound": 5302, "projectile": {"id": 2000, "start": 46, "angle": 5, "progress": 84, "startHeight": 12, "endHeight": 10}, "impact": 2001, "impactSound": 5194},
        "nexIce": {"anim": 9188, "sound": 171, "projectile": {"id": 2004, "start": 46, "angle": 5, "progress": 84, "startHeight": 15, "endHeight": 12}, "impact": 2005, "impactSound": 168},
        "nexZaros": {"anim": 9189, "sound": 5285, "projectile": {"id": 2007, "start": 46, "angle": 5, "progress": 84, "startHeight": 25, "endHeight": 24}, "impact": 2008, "impactHeight": 124, "impactSound": 5185},
        "mageIce": {"anim": 1979, "sound": 171, "projectile": {"id": 368, "start": 51, "angle": 16, "progress": 64, "startHeight": 43, "endHeight": 0}, "impact": 369},
        "mageSmoke": {"anim": 1979, "sound": 183, "projectile": {"id": 390, "start": 51, "angle": 16, "progress": 64, "startHeight": 43, "endHeight": 31}, "impact": 391, "impactHeight": 124},
        "mageBlood": {"anim": 1979, "sound": 106, "impact": 377, "hitDelay": 2},
        "mageShadow": {"anim": 1979, "sound": 178, "impact": 383, "hitDelay": 2},
        "priestIce": {"anim": 811, "sound": 171, "projectile": {"id": 368, "start": 51, "angle": 16, "progress": 64, "startHeight": 43, "endHeight": 0}, "impact": 369},
        "ritual": {"anim": 811, "sound": 5286, "projectile": {"id": 2010, "start": 30, "angle": 3, "progress": 0, "startHeight": 35, "endHeight": 48}},
        "graardorRanged": {"anim": 7021, "casterGfx": [1203, 30], "projectile": {"id": 1202, "start": 31, "base": 60, "perTile": 5, "angle": 9, "progress": 200, "startHeight": 0, "endHeight": 0}},
        "kreeTornado": {"anim": 6980, "sound": 3870, "projectile": {"id": 1199, "start": 51, "base": 60, "perTile": 8, "angle": 15, "progress": 64, "startHeight": 172, "endHeight": 124}},
        "kreeBlast": {"anim": 6980, "sound": 3870, "projectile": {"id": 1200, "start": 51, "base": 60, "perTile": 8, "angle": 15, "progress": 64, "startHeight": 172, "endHeight": 124}},
        "zilyMagic": {"anim": 6970, "sound": 3856, "impact": 1221, "hitDelay": 2},
        "krilFlames": {"anim": 6950, "sound": 3861, "casterGfx": [1224, 30], "projectile": {"id": 1225, "start": 50, "base": 56, "perTile": 0, "angle": 16, "progress": 155, "startHeight": 0, "endHeight": 0}},
        "zaklnFire": {"anim": 7077, "sound": 3861, "casterGfx": [1222, 0], "projectile": {"id": 1223, "start": 30, "base": 46, "perTile": 5, "angle": 15, "progress": 11, "startHeight": 120, "endHeight": 146}},
        "breeBolt": {"anim": 7026, "sound": 2693, "casterGfx": [1185, 0], "projectile": {"id": 1190, "start": 30, "base": 46, "perTile": 5, "angle": 15, "progress": 150, "startHeight": 240, "endHeight": 146}}
    },
    "acts": acts,
}
json.dump(scene, open(sys.argv[1], "w"), indent=1)
total = sum(a["length"] for a in acts)
print("acts", [a["length"] for a in acts], "total ticks", total, f"= {total*0.6/60:.1f} min")
