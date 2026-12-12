-- Run manually after backing up the inventory database and stopping the app.
SET XACT_ABORT ON;
BEGIN TRY
    BEGIN TRANSACTION;
    IF COL_LENGTH(N'dbo.receiving_transactions', N'packaging_run_id') IS NULL
        ALTER TABLE dbo.receiving_transactions ADD packaging_run_id CHAR(32) NULL;
    IF COL_LENGTH(N'dbo.usage_transactions', N'packaging_run_id') IS NULL
        ALTER TABLE dbo.usage_transactions ADD packaging_run_id CHAR(32) NULL;
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.receiving_transactions') AND name = N'UX_receiving_packaging_run')
        EXEC(N'CREATE UNIQUE INDEX UX_receiving_packaging_run ON dbo.receiving_transactions(packaging_run_id) WHERE packaging_run_id IS NOT NULL');
    COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
