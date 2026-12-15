import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


class BookingAPI(unittest.TestCase):
    def setUp(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        env = dict(os.environ, DB_PATH=str(Path(temp.name)/"test.sqlite"), PORT=str(port),
                   HOST="127.0.0.1", DEMO_PASSWORD="")
        proc = subprocess.Popen([sys.executable, "main.py"], env=env)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.terminate)
        self.base = f"http://127.0.0.1:{port}/api/"
        for _ in range(100):
            try:
                self.call("health")
                return
            except URLError:
                if proc.poll() is not None:
                    self.fail("Server exited during startup")
                time.sleep(0.1)
        self.fail("Server did not start")

    def call(self, path, body=None, cookie="", expected=200):
        req = Request(self.base+path, data=json.dumps(body).encode() if body is not None else None,
                      headers={"Content-Type":"application/json","Cookie":cookie})
        try:
            response = urlopen(req, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            data = json.load(response)
            self.assertEqual(response.status, expected, data)
            return data, response.headers.get("Set-Cookie","").split(";")[0]

    def test_booking_flow(self):
        self.assertEqual(len(self.call("rooms")[0]), 15)
        self.assertEqual(self.call("rooms/204")[0]["id"], 204)
        account = dict(name="Test", email="test@example.org", password="Example-123")
        _, first = self.call("register", account)
        self.call("register", account, expected=409)
        self.call("login", dict(account,password="Wrong-123"), expected=401)
        _, first = self.call("login", account, first)
        _, second = self.call("register", dict(account,email="other@example.org"))
        day = date.today()+timedelta(days=2)
        while day.weekday()>=5:
            day += timedelta(days=1)
        booking = dict(room=204,day=str(day),start=10,finish=12)
        self.call("bookings",booking,expected=401)
        self.call("bookings",dict(booking,finish=9),first,400)
        self.call("bookings",dict(booking,day="2020-01-01"),first,400)
        created,_ = self.call("bookings",booking,first,201)
        self.call("bookings",dict(booking,start=11),second,409)
        self.call("cancel",created,second,404)
        self.call("bookings",dict(booking,start=12,finish=13),second,201)
        self.assertEqual(len(self.call("bookings",cookie=first)[0]),1)
        self.assertEqual(len(self.call(f"schedule?room=204&from={day}")[0]),3)
        self.call("cancel",created,first)
        with ThreadPoolExecutor(2) as pool:
            def reserve(cookie):
                try:
                    self.call("bookings",booking,cookie,201)
                    return True
                except AssertionError as error:
                    if "409" not in str(error):
                        raise
                    return False
            self.assertEqual(sum(pool.map(reserve,[first,second])),1)
        self.call("feedback",dict(account,message="Testing feedback"),expected=201)
        self.call("logout",{},first)
        self.assertIsNone(self.call("me",cookie=first)[0])


if __name__ == "__main__":
    unittest.main()
