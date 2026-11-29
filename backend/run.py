import asyncio
import sys
import uvicorn

if __name__ == "__main__":
    if sys.platform == "win32":
        # Playwright uses asyncio.create_subprocess_exec() to launch the browser
        # binary, which requires ProactorEventLoop on Windows.
        #
        # Problem: uvicorn.run(loop="asyncio") calls asyncio.run() which on some
        # Python/uvicorn combinations creates a SelectorEventLoop (the base class
        # that raises NotImplementedError for subprocess creation).
        #
        # Fix: bypass asyncio.run() entirely. Create a ProactorEventLoop explicitly
        # and drive uvicorn.Server.serve() directly on it. The same ProactorEventLoop
        # is then used for both HTTP/WebSocket requests and the browser subprocess.
        #
        # Trade-off: uvicorn hot-reload (--reload) is disabled on Windows because
        # its subprocess-based reloader spawns fresh Python workers that don't
        # inherit this loop. Restart run.py manually after code changes.
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
        loop = asyncio.ProactorEventLoop()
        asyncio.set_event_loop(loop)

        config = uvicorn.Config("main:app", host="127.0.0.1", port=8000, reload=False)
        server = uvicorn.Server(config)
        try:
            loop.run_until_complete(server.serve())
        finally:
            loop.close()
    else:
        uvicorn.run("main:app", host="[IP_ADDRESS]", port=8000, reload=True)
